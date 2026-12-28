"""OpenAI-compatible LLM provider (Groq Cloud or Local Server) with SSE streaming."""

import asyncio
import json
import logging
import random
import re
from collections.abc import AsyncIterator
from typing import Any

import httpx

from app.core.config import Settings
from app.core.exceptions import ProviderError, RateLimitError
from app.providers.base import LLMStreamChunk

logger = logging.getLogger(__name__)

_RATE_LIMIT_ERROR_PREVIEW_CHARS = 600
_REASONING_EFFORT_MODEL_MARKERS = ("gpt-oss",)
_RETRY_AFTER_TEXT_RE = re.compile(r"try again in\s+(\d+(?:\.\d+)?)\s*(ms|s)\b", re.IGNORECASE)
_LIMIT_REQUESTED_RE = re.compile(r"Limit\s+(\d+).*?Requested\s+(\d+)", re.IGNORECASE)
_RETRY_JITTER_MAX_SECONDS = 0.25


def supports_reasoning_effort(model_name: str) -> bool:
    """Return True when the target model supports the reasoning_effort parameter."""
    lowered = model_name.strip().lower()
    return any(marker in lowered for marker in _REASONING_EFFORT_MODEL_MARKERS)


def parse_retry_after_seconds(headers: httpx.Headers, body_text: str) -> float | None:
    """Extract wait seconds from Retry-After header or error body text."""
    header_val = headers.get("retry-after")
    if header_val:
        try:
            parsed = float(header_val.strip())
            if parsed >= 0.0:
                return parsed
        except ValueError:
            pass

    match = _RETRY_AFTER_TEXT_RE.search(body_text)
    if not match:
        return None
    amount = float(match.group(1))
    unit = match.group(2).lower()
    return amount / 1000.0 if unit == "ms" else amount


def is_hard_request_limit_exceeded(body_text: str) -> bool:
    """Return True when a single request's requested tokens already exceed the org TPM limit."""
    match = _LIMIT_REQUESTED_RE.search(body_text)
    if not match:
        return False
    limit = int(match.group(1))
    requested = int(match.group(2))
    return requested > limit


class ThinkTagFilter:
    """Streaming filter that strips <think>...</think> blocks from reasoning models."""

    def __init__(self) -> None:
        self._in_think = False
        self._buffer = ""

    def feed(self, chunk: str) -> str:
        """Consume a token delta and return visible text outside <think> blocks."""
        self._buffer += chunk
        output_parts: list[str] = []

        while self._buffer:
            if self._in_think:
                end_idx = self._buffer.find("</think>")
                if end_idx == -1:
                    if len(self._buffer) > 16:
                        self._buffer = self._buffer[-16:]
                    break
                self._buffer = self._buffer[end_idx + len("</think>") :]
                self._in_think = False
            else:
                start_idx = self._buffer.find("<think>")
                if start_idx == -1:
                    safe_len = max(0, len(self._buffer) - 7)
                    if safe_len > 0:
                        output_parts.append(self._buffer[:safe_len])
                        self._buffer = self._buffer[safe_len:]
                    break
                if start_idx > 0:
                    output_parts.append(self._buffer[:start_idx])
                self._buffer = self._buffer[start_idx + len("<think>") :]
                self._in_think = True

        return "".join(output_parts)

    def flush(self) -> str:
        """Flush remaining buffered visible text when stream ends."""
        if self._in_think:
            self._buffer = ""
            return ""
        rem = self._buffer
        self._buffer = ""
        return rem


class GroqLLMProvider:
    """Async OpenAI-compatible LLM client (Groq Cloud or Local Server) configured from .env."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.api_key = settings.effective_llm_api_key
        self.base_url = settings.effective_llm_api_base_url.rstrip("/")
        self.default_model = settings.effective_llm_model
        self.reasoning_effort = settings.effective_llm_reasoning_effort
        self.rate_limit_max_retries = settings.effective_llm_rate_limit_max_retries
        self.rate_limit_max_wait_seconds = settings.effective_llm_rate_limit_max_wait_seconds

    def _requires_api_key(self) -> bool:
        return "api.groq.com" in self.base_url.lower()

    def _headers(self) -> dict[str, str]:
        if not self.api_key and self._requires_api_key():
            raise ProviderError("LLM_API_KEY / GROQ_API_KEY is not configured in .env.")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        model: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> AsyncIterator[LLMStreamChunk]:
        """Stream chat completion tokens from the configured OpenAI-compatible endpoint."""
        target_model = (model or self.default_model).strip()
        payload: dict[str, Any] = {
            "model": target_model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": True,
        }
        if self.reasoning_effort != "none" and supports_reasoning_effort(target_model):
            payload["reasoning_effort"] = self.reasoning_effort

        think_filter = ThinkTagFilter()

        try:
            for attempt in range(self.rate_limit_max_retries + 1):
                think_filter = ThinkTagFilter()
                retry_wait_seconds: float | None = None

                async with self.http_client.stream(
                    "POST",
                    f"{self.base_url}/chat/completions",
                    headers=self._headers(),
                    json=payload,
                    timeout=90.0,
                ) as response:
                    if response.status_code == 429:
                        body = await response.aread()
                        text = body.decode("utf-8", "ignore")
                        preview = text[:_RATE_LIMIT_ERROR_PREVIEW_CHARS]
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
                            retry_wait_seconds = wait_seconds + random.uniform(
                                0.0, _RETRY_JITTER_MAX_SECONDS
                            )
                            logger.warning(
                                "LLM 429 rate limit on attempt %d/%d; retrying in %.2fs: %s",
                                attempt + 1,
                                self.rate_limit_max_retries + 1,
                                retry_wait_seconds,
                                preview,
                            )
                        else:
                            raise RateLimitError(f"Groq rate limit exceeded: {preview}")
                    elif response.status_code != 200:
                        body = await response.aread()
                        msg = body.decode("utf-8", "ignore")[:300]
                        raise ProviderError(f"LLM API error ({response.status_code}): {msg}")
                    else:
                        async for line in response.aiter_lines():
                            if not line or not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if data_str == "[DONE]":
                                break
                            try:
                                event_data = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue

                            usage = event_data.get("usage")
                            choices = event_data.get("choices") or []
                            if not choices:
                                if usage:
                                    yield LLMStreamChunk(usage=usage)
                                continue
                            choice = choices[0]
                            delta_obj = choice.get("delta") or {}
                            delta_content = delta_obj.get("content") or ""
                            finish_reason = choice.get("finish_reason")
                            if delta_content:
                                visible = think_filter.feed(delta_content)
                                if visible:
                                    yield LLMStreamChunk(delta=visible)
                            if finish_reason or usage:
                                tail = think_filter.flush()
                                if tail:
                                    yield LLMStreamChunk(delta=tail)
                                yield LLMStreamChunk(finish_reason=finish_reason, usage=usage)

                if retry_wait_seconds is not None:
                    await asyncio.sleep(retry_wait_seconds)
                    continue
                break
        except httpx.HTTPError as exc:
            raise ProviderError(f"LLM network error: {exc}") from exc

        tail = think_filter.flush()
        if tail:
            yield LLMStreamChunk(delta=tail)

    async def health_check(self) -> dict[str, Any]:
        """Verify LLM credentials (when required) and endpoint reachability."""
        if not self.api_key and self._requires_api_key():
            return {
                "status": "unhealthy",
                "base_url": self.base_url,
                "detail": "LLM_API_KEY / GROQ_API_KEY is missing in .env",
            }
        try:
            response = await self.http_client.get(
                f"{self.base_url}/models",
                headers=self._headers(),
                timeout=6.0,
            )
            if response.status_code == 200:
                return {
                    "status": "healthy",
                    "base_url": self.base_url,
                    "default_model": self.default_model,
                }
            return {
                "status": "degraded",
                "base_url": self.base_url,
                "default_model": self.default_model,
                "detail": f"HTTP {response.status_code}",
            }
        except Exception as exc:
            return {"status": "unhealthy", "base_url": self.base_url, "detail": str(exc)}


OpenAICompatibleLLMProvider = GroqLLMProvider
