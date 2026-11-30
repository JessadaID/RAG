"""Groq Cloud LLM provider with env-driven models and SSE streaming."""

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx

from app.core.config import Settings
from app.core.exceptions import ProviderError, RateLimitError
from app.providers.base import LLMStreamChunk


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
    """Async Groq OpenAI-compatible client configured from .env."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.api_key = settings.groq_api_key.strip()
        self.base_url = settings.groq_api_base_url.rstrip("/")
        self.default_model = settings.groq_model

    def _headers(self) -> dict[str, str]:
        if not self.api_key:
            raise ProviderError("GROQ_API_KEY is not configured in .env.")
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    async def stream_chat(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> AsyncIterator[LLMStreamChunk]:
        """Stream chat completion tokens from Groq API."""
        target_model = (model or self.default_model).strip()
        payload = {
            "model": target_model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": True,
        }
        think_filter = ThinkTagFilter()

        try:
            async with self.http_client.stream(
                "POST",
                f"{self.base_url}/chat/completions",
                headers=self._headers(),
                json=payload,
                timeout=90.0,
            ) as response:
                if response.status_code == 429:
                    body = await response.aread()
                    msg = body.decode("utf-8", "ignore")[:200]
                    raise RateLimitError(f"Groq rate limit exceeded: {msg}")
                if response.status_code != 200:
                    body = await response.aread()
                    msg = body.decode("utf-8", "ignore")[:300]
                    raise ProviderError(f"Groq API error ({response.status_code}): {msg}")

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
                    delta_content = choice.get("delta", {}).get("content") or ""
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
        except httpx.HTTPError as exc:
            raise ProviderError(f"Groq network error: {exc}") from exc

        tail = think_filter.flush()
        if tail:
            yield LLMStreamChunk(delta=tail)

    async def health_check(self) -> dict[str, Any]:
        """Verify GROQ_API_KEY configuration and Groq endpoint reachability."""
        if not self.api_key:
            return {"status": "unhealthy", "detail": "GROQ_API_KEY is missing in .env"}
        try:
            response = await self.http_client.get(
                f"{self.base_url}/models",
                headers=self._headers(),
                timeout=6.0,
            )
            if response.status_code == 200:
                return {"status": "healthy", "default_model": self.default_model}
            return {
                "status": "degraded",
                "default_model": self.default_model,
                "detail": f"HTTP {response.status_code}",
            }
        except Exception as exc:
            return {"status": "unhealthy", "detail": str(exc)}
