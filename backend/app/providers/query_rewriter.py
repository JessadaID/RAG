"""LLM-based query normalization and multi-turn rewriting providers."""

import logging
import re
import time
from typing import Any

import httpx

from app.core.config import (
    DEFAULT_MAX_HISTORY_MESSAGE_CHARS,
    MAX_REWRITTEN_QUERY_CHARS,
    Settings,
)
from app.core.exceptions import ProviderError
from app.providers.base import QueryRewriteResult, QueryRewriterProvider
from app.providers.llm import supports_reasoning_effort

logger = logging.getLogger(__name__)

QUERY_REWRITER_SYSTEM_PROMPT = """You are a precise search-query rewriter for a Thai/English RAG KB.
Rewrite the user's latest question into ONE concise, self-contained search query
suitable for vector and keyword retrieval.

Rules:
1. Normalize colloquial, verbose, or conversational phrasing into clear search terms
   — even when there is no conversation history.
2. Resolve Thai and English pronouns, demonstratives, and elliptical follow-ups
   (e.g. มัน, อันนี้, เรื่องนั้น, แล้ว..., it, that) using the conversation history.
3. If the latest question shifts to a new topic, discard unrelated constraints from earlier turns.
4. Preserve proper nouns, numbers, dates, document codes, acronyms, and technical terms accurately.
5. Keep the same language as the user's latest question.
6. Output ONLY the rewritten search query text.
   No explanations, no quotes, no prefixes, no markdown."""

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_UNCLOSED_THINK_RE = re.compile(r"<think>.*$", re.DOTALL | re.IGNORECASE)
_CODE_FENCE_RE = re.compile(r"^```(?:text|markdown)?\s*(.*?)\s*```$", re.DOTALL | re.IGNORECASE)
_PREFIX_RE = re.compile(
    r"^(?:rewritten\s+query|standalone\s+question|search\s+query|query|คำค้นหา|คำค้น|คำถาม)\s*:\s*",
    re.IGNORECASE,
)
_WHITESPACE_RE = re.compile(r"\s+")
_WRAPPING_QUOTES = "\"'`“”‘’"
_HEALTH_CHECK_TIMEOUT_SECONDS = 5.0


def sanitize_rewritten_query(raw_output: str, fallback_query: str) -> str:
    """Clean LLM output into a single bounded search query string or fall back safely."""
    fallback = fallback_query.strip()
    if not raw_output:
        return fallback

    cleaned = _THINK_BLOCK_RE.sub("", raw_output)
    cleaned = _UNCLOSED_THINK_RE.sub("", cleaned).strip()

    fence_match = _CODE_FENCE_RE.match(cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    cleaned = _PREFIX_RE.sub("", cleaned).strip()
    cleaned = cleaned.strip(_WRAPPING_QUOTES).strip()
    cleaned = _PREFIX_RE.sub("", cleaned).strip()
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()

    if not cleaned or len(cleaned) > MAX_REWRITTEN_QUERY_CHARS:
        return fallback
    return cleaned


def _build_rewriter_messages(
    question: str,
    history: list[dict[str, str]],
    *,
    max_history_messages: int,
    max_message_chars: int = DEFAULT_MAX_HISTORY_MESSAGE_CHARS,
) -> list[dict[str, str]]:
    """Format system prompt, bounded recent chat history, and latest user question."""
    history_lines: list[str] = []
    if max_history_messages > 0 and history:
        for item in history[-max_history_messages:]:
            role_raw = str(item.get("role") or "user").strip().lower()
            if role_raw not in {"user", "assistant"}:
                continue
            content = str(item.get("content") or "").strip()
            if not content:
                continue
            if len(content) > max_message_chars:
                content = content[:max_message_chars].rstrip() + "..."
            label = "User" if role_raw == "user" else "Assistant"
            history_lines.append(f"{label}: {content}")

    history_block = "\n".join(history_lines) if history_lines else "(none)"
    user_payload = (
        f"Conversation History:\n{history_block}\n\n"
        f"Latest User Question:\n{question.strip()}\n\n"
        "Rewritten Query:"
    )
    return [
        {"role": "system", "content": QUERY_REWRITER_SYSTEM_PROMPT},
        {"role": "user", "content": user_payload},
    ]


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


class DisabledQueryRewriter:
    """No-op query rewriter passing the user's trimmed question straight through."""

    async def rewrite_query(
        self,
        question: str,
        history: list[dict[str, str]],
    ) -> QueryRewriteResult:
        _ = history
        cleaned = question.strip()
        return QueryRewriteResult(rewritten_query=cleaned, was_rewritten=False)

    async def health_check(self) -> dict[str, Any]:
        return {"status": "disabled", "provider": "disabled"}


class OpenAICompatibleQueryRewriter:
    """Query rewriter calling an OpenAI-compatible /chat/completions endpoint."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = settings.query_rewriter_api_base_url.strip().rstrip("/")
        self.api_key = settings.query_rewriter_api_key.strip()
        self.model = settings.query_rewriter_model.strip()
        self.temperature = settings.query_rewriter_temperature
        self.max_tokens = settings.query_rewriter_max_tokens
        self.timeout_seconds = settings.query_rewriter_timeout_seconds
        self.history_messages = settings.query_rewriter_history_messages
        self.reasoning_effort = settings.query_rewriter_reasoning_effort
        self.fail_open = settings.query_rewriter_fail_open
        self.max_message_chars = settings.llm_max_history_message_chars

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def _handle_failure(
        self,
        fallback_query: str,
        elapsed_ms: int,
        error_msg: str,
    ) -> QueryRewriteResult:
        logger.warning("Query rewriter failed (fail_open=%s): %s", self.fail_open, error_msg)
        if not self.fail_open:
            raise ProviderError(f"Query rewriter failed: {error_msg}")
        return QueryRewriteResult(
            rewritten_query=fallback_query,
            was_rewritten=False,
            latency_ms=elapsed_ms,
            fallback_used=True,
            error=error_msg,
        )

    async def rewrite_query(
        self,
        question: str,
        history: list[dict[str, str]],
    ) -> QueryRewriteResult:
        raw_question = question.strip()
        if not raw_question:
            return QueryRewriteResult(rewritten_query="", was_rewritten=False)
        if not self.base_url or not self.model:
            return self._handle_failure(
                raw_question,
                0,
                "QUERY_REWRITER_API_BASE_URL or QUERY_REWRITER_MODEL is missing.",
            )

        messages = _build_rewriter_messages(
            raw_question,
            history,
            max_history_messages=self.history_messages,
            max_message_chars=self.max_message_chars,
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
            response = await self.http_client.post(
                f"{self.base_url}/chat/completions",
                headers=self._headers(),
                json=payload,
                timeout=self.timeout_seconds,
            )
            elapsed_ms = _elapsed_ms(started)
            if response.status_code != 200:
                detail = response.text[:300]
                return self._handle_failure(
                    raw_question, elapsed_ms, f"HTTP {response.status_code}: {detail}"
                )
            data = response.json()
            choices = data.get("choices") or []
            content = str((choices[0].get("message") or {}).get("content") or "") if choices else ""
            rewritten = sanitize_rewritten_query(content, raw_question)
            return QueryRewriteResult(
                rewritten_query=rewritten,
                was_rewritten=rewritten.lower() != raw_question.lower(),
                latency_ms=elapsed_ms,
                fallback_used=False,
            )
        except Exception as exc:
            return self._handle_failure(raw_question, _elapsed_ms(started), str(exc))

    async def health_check(self) -> dict[str, Any]:
        if not self.base_url or not self.model:
            return {
                "status": "unhealthy",
                "provider": "openai_compatible",
                "base_url": self.base_url,
                "model": self.model,
                "detail": "QUERY_REWRITER_API_BASE_URL or QUERY_REWRITER_MODEL is missing",
            }
        try:
            response = await self.http_client.get(
                f"{self.base_url}/models",
                headers=self._headers(),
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


class OllamaQueryRewriter:
    """Query rewriter calling an Ollama /api/chat endpoint."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = (
            settings.query_rewriter_api_base_url.strip() or settings.ollama_base_url.strip()
        ).rstrip("/")
        self.api_key = settings.query_rewriter_api_key.strip()
        self.model = settings.query_rewriter_model.strip()
        self.temperature = settings.query_rewriter_temperature
        self.max_tokens = settings.query_rewriter_max_tokens
        self.timeout_seconds = settings.query_rewriter_timeout_seconds
        self.history_messages = settings.query_rewriter_history_messages
        self.fail_open = settings.query_rewriter_fail_open
        self.max_message_chars = settings.llm_max_history_message_chars

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def _handle_failure(
        self,
        fallback_query: str,
        elapsed_ms: int,
        error_msg: str,
    ) -> QueryRewriteResult:
        logger.warning("Ollama query rewriter failed (fail_open=%s): %s", self.fail_open, error_msg)
        if not self.fail_open:
            raise ProviderError(f"Query rewriter failed: {error_msg}")
        return QueryRewriteResult(
            rewritten_query=fallback_query,
            was_rewritten=False,
            latency_ms=elapsed_ms,
            fallback_used=True,
            error=error_msg,
        )

    async def rewrite_query(
        self,
        question: str,
        history: list[dict[str, str]],
    ) -> QueryRewriteResult:
        raw_question = question.strip()
        if not raw_question:
            return QueryRewriteResult(rewritten_query="", was_rewritten=False)
        if not self.base_url or not self.model:
            return self._handle_failure(
                raw_question,
                0,
                "QUERY_REWRITER_API_BASE_URL or QUERY_REWRITER_MODEL is missing.",
            )

        messages = _build_rewriter_messages(
            raw_question,
            history,
            max_history_messages=self.history_messages,
            max_message_chars=self.max_message_chars,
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
                headers=self._headers(),
                json=payload,
                timeout=self.timeout_seconds,
            )
            elapsed_ms = _elapsed_ms(started)
            if response.status_code != 200:
                detail = response.text[:300]
                return self._handle_failure(
                    raw_question, elapsed_ms, f"HTTP {response.status_code}: {detail}"
                )
            raw = str((response.json().get("message") or {}).get("content") or "")
            rewritten = sanitize_rewritten_query(raw, raw_question)
            return QueryRewriteResult(
                rewritten_query=rewritten,
                was_rewritten=rewritten.lower() != raw_question.lower(),
                latency_ms=elapsed_ms,
                fallback_used=False,
            )
        except Exception as exc:
            return self._handle_failure(raw_question, _elapsed_ms(started), str(exc))

    async def health_check(self) -> dict[str, Any]:
        if not self.base_url or not self.model:
            return {
                "status": "unhealthy",
                "provider": "ollama",
                "base_url": self.base_url,
                "model": self.model,
                "detail": "QUERY_REWRITER_MODEL is missing",
            }
        try:
            response = await self.http_client.get(
                f"{self.base_url}/api/tags",
                headers=self._headers(),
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


def create_query_rewriter(
    http_client: httpx.AsyncClient,
    settings: Settings,
) -> QueryRewriterProvider:
    """Factory creating the configured query rewriter provider from Settings."""
    provider = settings.query_rewriter_provider
    if provider == "openai_compatible":
        return OpenAICompatibleQueryRewriter(http_client=http_client, settings=settings)
    if provider == "ollama":
        return OllamaQueryRewriter(http_client=http_client, settings=settings)
    return DisabledQueryRewriter()
