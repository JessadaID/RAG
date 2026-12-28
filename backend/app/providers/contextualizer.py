"""Anthropic Contextual Retrieval providers (disabled | openai_compatible | ollama)."""

import asyncio
import logging
import random
import re
import time
from typing import Any

import httpx

from app.core.config import (
    DEFAULT_CONTEXTUALIZER_DOC_OVERVIEW_CHARS,
    DEFAULT_CONTEXTUALIZER_PARENT_CHARS,
    MAX_CONTEXTUAL_SUMMARY_CHARS,
    Settings,
)
from app.core.exceptions import ProviderError
from app.providers.base import ContextualizeResult, ContextualizerProvider
from app.providers.llm import (
    is_hard_request_limit_exceeded,
    parse_retry_after_seconds,
    supports_reasoning_effort,
)

logger = logging.getLogger(__name__)

CONTEXTUALIZER_SYSTEM_PROMPT = """You write short situational context to situate a document chunk
for search retrieval (Contextual Retrieval).

Rules:
1. Write 1-2 concise sentences explaining what this chunk covers and how it fits
   in the overall document and section.
2. Preserve exact entity names, product/policy codes, numbers, and technical terms.
3. Write in the same language as the chunk (Thai for Thai documents, English for English).
4. Output ONLY the context sentences. No quotes, no prefixes, no explanations, no markdown."""

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_UNCLOSED_THINK_RE = re.compile(r"<think>.*$", re.DOTALL | re.IGNORECASE)
_CODE_FENCE_RE = re.compile(r"^```(?:text|markdown)?\s*(.*?)\s*```$", re.DOTALL | re.IGNORECASE)
_PREFIX_RE = re.compile(
    r"^(?:context|summary|description|บริบท|สรุปบริบท|คำอธิบาย)\s*:\s*",
    re.IGNORECASE,
)
_WHITESPACE_RE = re.compile(r"\s+")
_WRAPPING_QUOTES = "\"'`“”‘’"
_HEALTH_CHECK_TIMEOUT_SECONDS = 5.0
_RETRY_JITTER_MAX_SECONDS = 0.25
_MAX_OUTLINE_HEADINGS = 20


def sanitize_context_summary(raw_output: str) -> str:
    """Strip reasoning tags, formatting noise, and cap length for chunk context summaries."""
    if not raw_output:
        return ""
    cleaned = _THINK_BLOCK_RE.sub("", raw_output)
    cleaned = _UNCLOSED_THINK_RE.sub("", cleaned).strip()

    fence_match = _CODE_FENCE_RE.match(cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    cleaned = _PREFIX_RE.sub("", cleaned).strip()
    cleaned = cleaned.strip(_WRAPPING_QUOTES).strip()
    cleaned = _PREFIX_RE.sub("", cleaned).strip()
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()

    if not cleaned:
        return ""
    if len(cleaned) > MAX_CONTEXTUAL_SUMMARY_CHARS:
        return cleaned[:MAX_CONTEXTUAL_SUMMARY_CHARS].rstrip()
    return cleaned


def build_document_overview(
    filename: str,
    pages: list[tuple[int, str]],
    parent_drafts: list[Any],
    *,
    max_chars: int = DEFAULT_CONTEXTUALIZER_DOC_OVERVIEW_CHARS,
) -> str:
    """Build a compact Document Overview from filename, heading outline, and opening excerpt."""
    headings: list[str] = []
    seen: set[str] = set()
    for parent in parent_drafts:
        heading = str(getattr(parent, "heading_path", "") or "").strip()
        if not heading or heading in seen:
            continue
        seen.add(heading)
        headings.append(heading)
        if len(headings) >= _MAX_OUTLINE_HEADINGS:
            break

    parts: list[str] = [f"Document: {filename}"]
    if headings:
        parts.append("Outline: " + " | ".join(headings))

    header = "\n".join(parts)
    remaining = max_chars - len(header) - 2
    if remaining > 80:
        opening_texts: list[str] = []
        used = 0
        for _page_num, markdown in pages:
            snippet = _WHITESPACE_RE.sub(" ", (markdown or "").strip())
            if not snippet:
                continue
            take = min(len(snippet), remaining - used)
            if take <= 0:
                break
            opening_texts.append(snippet[:take])
            used += take + 1
            if used >= remaining:
                break
        if opening_texts:
            parts.append("Excerpt: " + " ".join(opening_texts).strip())

    overview = "\n".join(parts)
    return overview[:max_chars].rstrip()


def _build_contextualizer_messages(
    *,
    document_overview: str,
    parent_content: str,
    chunk_content: str,
    filename: str,
    page_number: int,
    heading_path: str,
) -> list[dict[str, str]]:
    clipped_parent = parent_content.strip()
    if len(clipped_parent) > DEFAULT_CONTEXTUALIZER_PARENT_CHARS:
        clipped_parent = clipped_parent[:DEFAULT_CONTEXTUALIZER_PARENT_CHARS].rstrip() + "..."

    heading_label = heading_path.strip() or "(main content)"
    user_payload = (
        f"<document_overview>\n{document_overview}\n</document_overview>\n\n"
        f"<section_metadata>File: {filename} | Page: {page_number} | "
        f"Section: {heading_label}</section_metadata>\n\n"
        f"<parent_section>\n{clipped_parent}\n</parent_section>\n\n"
        f"<target_chunk>\n{chunk_content.strip()}\n</target_chunk>\n\n"
        "Write concise situational context for <target_chunk>:"
    )
    return [
        {"role": "system", "content": CONTEXTUALIZER_SYSTEM_PROMPT},
        {"role": "user", "content": user_payload},
    ]


def _auth_headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


class DisabledContextualizer:
    """No-op contextualizer used when CONTEXTUALIZER_PROVIDER=disabled."""

    async def generate_chunk_context(
        self,
        *,
        document_overview: str,
        parent_content: str,
        chunk_content: str,
        filename: str,
        page_number: int,
        heading_path: str,
    ) -> ContextualizeResult:
        _ = (document_overview, parent_content, chunk_content, filename, page_number, heading_path)
        return ContextualizeResult(context_prefix="", was_contextualized=False)

    async def health_check(self) -> dict[str, Any]:
        return {"status": "disabled", "provider": "disabled"}


class OpenAICompatibleContextualizer:
    """Contextualizer calling an OpenAI-compatible /chat/completions endpoint with 429 retry."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = settings.contextualizer_api_base_url.strip().rstrip("/")
        self.api_key = settings.contextualizer_api_key.strip()
        self.model = settings.contextualizer_model.strip()
        self.temperature = settings.contextualizer_temperature
        self.max_tokens = settings.contextualizer_max_tokens
        self.timeout_seconds = settings.contextualizer_timeout_seconds
        self.rate_limit_max_retries = settings.contextualizer_rate_limit_max_retries
        self.rate_limit_max_wait_seconds = settings.contextualizer_rate_limit_max_wait_seconds
        self.reasoning_effort = settings.contextualizer_reasoning_effort
        self.fail_open = settings.contextualizer_fail_open

    def _handle_failure(self, elapsed_ms: int, error_msg: str) -> ContextualizeResult:
        logger.warning("Contextualizer failed (fail_open=%s): %s", self.fail_open, error_msg)
        if not self.fail_open:
            raise ProviderError(f"Contextualizer failed: {error_msg}")
        return ContextualizeResult(
            context_prefix="",
            was_contextualized=False,
            latency_ms=elapsed_ms,
            fallback_used=True,
            error=error_msg,
        )

    async def generate_chunk_context(
        self,
        *,
        document_overview: str,
        parent_content: str,
        chunk_content: str,
        filename: str,
        page_number: int,
        heading_path: str,
    ) -> ContextualizeResult:
        if not chunk_content.strip():
            return ContextualizeResult(context_prefix="", was_contextualized=False)
        if not self.base_url or not self.model:
            return self._handle_failure(
                0,
                "CONTEXTUALIZER_API_BASE_URL or CONTEXTUALIZER_MODEL is missing.",
            )

        messages = _build_contextualizer_messages(
            document_overview=document_overview,
            parent_content=parent_content,
            chunk_content=chunk_content,
            filename=filename,
            page_number=page_number,
            heading_path=heading_path,
        )
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
            "stream": False,
        }
        if self.reasoning_effort != "none" and supports_reasoning_effort(self.model):
            payload["reasoning_effort"] = self.reasoning_effort

        started = time.perf_counter()
        try:
            for attempt in range(self.rate_limit_max_retries + 1):
                response = await self.http_client.post(
                    f"{self.base_url}/chat/completions",
                    headers=_auth_headers(self.api_key),
                    json=payload,
                    timeout=self.timeout_seconds,
                )
                if response.status_code == 429:
                    text = response.text
                    parsed_wait = parse_retry_after_seconds(response.headers, text)
                    wait_seconds = (
                        parsed_wait
                        if parsed_wait is not None
                        else min(float(2 ** (attempt + 1)), self.rate_limit_max_wait_seconds)
                    )
                    can_retry = (
                        attempt < self.rate_limit_max_retries
                        and not is_hard_request_limit_exceeded(text)
                        and wait_seconds <= self.rate_limit_max_wait_seconds
                    )
                    if can_retry:
                        sleep_for = wait_seconds + random.uniform(0.0, _RETRY_JITTER_MAX_SECONDS)
                        logger.warning(
                            "Contextualizer 429 on attempt %d/%d; retrying in %.2fs",
                            attempt + 1,
                            self.rate_limit_max_retries + 1,
                            sleep_for,
                        )
                        await asyncio.sleep(sleep_for)
                        continue
                    return self._handle_failure(
                        _elapsed_ms(started), f"HTTP 429: {text[:300]}"
                    )

                elapsed_ms = _elapsed_ms(started)
                if response.status_code != 200:
                    return self._handle_failure(
                        elapsed_ms, f"HTTP {response.status_code}: {response.text[:300]}"
                    )

                choices = response.json().get("choices") or []
                raw = str((choices[0].get("message") or {}).get("content") or "") if choices else ""
                summary = sanitize_context_summary(raw)
                if not summary:
                    return ContextualizeResult(
                        context_prefix="",
                        was_contextualized=False,
                        latency_ms=elapsed_ms,
                        fallback_used=True,
                        error="Empty context summary returned",
                    )
                return ContextualizeResult(
                    context_prefix=summary,
                    was_contextualized=True,
                    latency_ms=elapsed_ms,
                )
        except ProviderError:
            raise
        except Exception as exc:
            return self._handle_failure(_elapsed_ms(started), str(exc))

        return self._handle_failure(_elapsed_ms(started), "Exhausted retry attempts.")

    async def health_check(self) -> dict[str, Any]:
        if not self.base_url or not self.model:
            return {
                "status": "unhealthy",
                "provider": "openai_compatible",
                "base_url": self.base_url,
                "model": self.model,
                "detail": "CONTEXTUALIZER_API_BASE_URL or CONTEXTUALIZER_MODEL is missing",
            }
        try:
            response = await self.http_client.get(
                f"{self.base_url}/models",
                headers=_auth_headers(self.api_key),
                timeout=_HEALTH_CHECK_TIMEOUT_SECONDS,
            )
            if response.status_code == 200:
                return {
                    "status": "healthy",
                    "provider": "openai_compatible",
                    "base_url": self.base_url,
                    "model": self.model,
                }
            return {
                "status": "degraded",
                "provider": "openai_compatible",
                "base_url": self.base_url,
                "model": self.model,
                "detail": f"HTTP {response.status_code}",
            }
        except Exception as exc:
            return {
                "status": "unhealthy",
                "provider": "openai_compatible",
                "base_url": self.base_url,
                "model": self.model,
                "detail": str(exc),
            }


class OllamaContextualizer:
    """Contextualizer calling an Ollama /api/chat endpoint."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = (
            settings.contextualizer_api_base_url.strip() or settings.ollama_base_url.strip()
        ).rstrip("/")
        self.api_key = settings.contextualizer_api_key.strip()
        self.model = settings.contextualizer_model.strip()
        self.temperature = settings.contextualizer_temperature
        self.max_tokens = settings.contextualizer_max_tokens
        self.timeout_seconds = settings.contextualizer_timeout_seconds
        self.fail_open = settings.contextualizer_fail_open

    def _handle_failure(self, elapsed_ms: int, error_msg: str) -> ContextualizeResult:
        logger.warning("Ollama contextualizer failed (fail_open=%s): %s", self.fail_open, error_msg)
        if not self.fail_open:
            raise ProviderError(f"Contextualizer failed: {error_msg}")
        return ContextualizeResult(
            context_prefix="",
            was_contextualized=False,
            latency_ms=elapsed_ms,
            fallback_used=True,
            error=error_msg,
        )

    async def generate_chunk_context(
        self,
        *,
        document_overview: str,
        parent_content: str,
        chunk_content: str,
        filename: str,
        page_number: int,
        heading_path: str,
    ) -> ContextualizeResult:
        if not chunk_content.strip():
            return ContextualizeResult(context_prefix="", was_contextualized=False)
        if not self.base_url or not self.model:
            return self._handle_failure(
                0,
                "CONTEXTUALIZER_API_BASE_URL or CONTEXTUALIZER_MODEL is missing.",
            )

        messages = _build_contextualizer_messages(
            document_overview=document_overview,
            parent_content=parent_content,
            chunk_content=chunk_content,
            filename=filename,
            page_number=page_number,
            heading_path=heading_path,
        )
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": False,
            "think": False,
            "options": {
                "temperature": self.temperature,
                "num_predict": self.max_tokens,
            },
        }
        started = time.perf_counter()
        try:
            response = await self.http_client.post(
                f"{self.base_url}/api/chat",
                headers=_auth_headers(self.api_key),
                json=payload,
                timeout=self.timeout_seconds,
            )
            elapsed_ms = _elapsed_ms(started)
            if response.status_code != 200:
                return self._handle_failure(
                    elapsed_ms, f"HTTP {response.status_code}: {response.text[:300]}"
                )
            raw = str((response.json().get("message") or {}).get("content") or "")
            summary = sanitize_context_summary(raw)
            if not summary:
                return ContextualizeResult(
                    context_prefix="",
                    was_contextualized=False,
                    latency_ms=elapsed_ms,
                    fallback_used=True,
                    error="Empty context summary returned",
                )
            return ContextualizeResult(
                context_prefix=summary,
                was_contextualized=True,
                latency_ms=elapsed_ms,
            )
        except ProviderError:
            raise
        except Exception as exc:
            return self._handle_failure(_elapsed_ms(started), str(exc))

    async def health_check(self) -> dict[str, Any]:
        if not self.base_url or not self.model:
            return {
                "status": "unhealthy",
                "provider": "ollama",
                "base_url": self.base_url,
                "model": self.model,
                "detail": "CONTEXTUALIZER_MODEL is missing",
            }
        try:
            response = await self.http_client.get(
                f"{self.base_url}/api/tags",
                headers=_auth_headers(self.api_key),
                timeout=_HEALTH_CHECK_TIMEOUT_SECONDS,
            )
            if response.status_code != 200:
                return {
                    "status": "unhealthy",
                    "provider": "ollama",
                    "base_url": self.base_url,
                    "model": self.model,
                    "detail": f"HTTP {response.status_code}",
                }
            models = [str(m.get("name", "")) for m in response.json().get("models", [])]
            target_prefix = self.model.split(":")[0]
            has_model = any(
                name == self.model or name.split(":")[0] == target_prefix for name in models
            )
            return {
                "status": "healthy" if has_model else "degraded",
                "provider": "ollama",
                "base_url": self.base_url,
                "model": self.model,
                "model_available": has_model,
            }
        except Exception as exc:
            return {
                "status": "unhealthy",
                "provider": "ollama",
                "base_url": self.base_url,
                "model": self.model,
                "detail": str(exc),
            }


def create_contextualizer(
    http_client: httpx.AsyncClient,
    settings: Settings,
) -> ContextualizerProvider:
    """Factory creating the configured Contextual Retrieval provider from Settings."""
    provider = settings.contextualizer_provider
    if provider == "openai_compatible":
        return OpenAICompatibleContextualizer(http_client=http_client, settings=settings)
    if provider == "ollama":
        return OllamaContextualizer(http_client=http_client, settings=settings)
    return DisabledContextualizer()
