"""Input prompt safety guard providers (disabled | openai_compatible | ollama)."""

import re
import time
from typing import Any

import httpx

from app.core.config import DEFAULT_PROMPT_GUARD_MAX_TOKENS, Settings
from app.providers.base import PromptGuardProvider, PromptGuardResult

_SAFETY_RE = re.compile(r"Safety\s*:\s*(Safe|Controversial|Unsafe)", re.IGNORECASE)
_CATEGORIES_RE = re.compile(r"Categories\s*:\s*(.+)", re.IGNORECASE)
_HEALTH_CHECK_TIMEOUT_SECONDS = 5.0


def parse_qwen3guard_output(
    raw_text: str,
    *,
    block_controversial: bool = False,
    fail_open: bool = True,
) -> tuple[bool, str, tuple[str, ...]]:
    """Parse `Safety: ...` and `Categories: ...` lines from Qwen3Guard-Gen output."""
    safety_match = _SAFETY_RE.search(raw_text or "")
    if safety_match is None:
        return fail_open, "error", ()

    level = safety_match.group(1).lower()
    categories: list[str] = []
    cat_match = _CATEGORIES_RE.search(raw_text)
    if cat_match is not None:
        for item in cat_match.group(1).split(","):
            cleaned = item.strip()
            if cleaned and cleaned.lower() != "none":
                categories.append(cleaned)

    is_safe = level == "safe" or (level == "controversial" and not block_controversial)
    return is_safe, level, tuple(categories)


def _auth_headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


class DisabledPromptGuard:
    """No-op prompt guard used when PROMPT_GUARD_PROVIDER=disabled."""

    async def check_prompt(self, text: str) -> PromptGuardResult:
        _ = text
        return PromptGuardResult(is_safe=True, safety_level="skipped")

    async def health_check(self) -> dict[str, Any]:
        return {"status": "disabled", "provider": "disabled"}


class OpenAICompatiblePromptGuardProvider:
    """Prompt safety guard calling an OpenAI-compatible /chat/completions endpoint."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = settings.prompt_guard_api_base_url.strip().rstrip("/")
        self.api_key = settings.prompt_guard_api_key.strip()
        self.model = settings.prompt_guard_model.strip()
        self.timeout_seconds = settings.prompt_guard_timeout_seconds
        self.block_controversial = settings.prompt_guard_block_controversial
        self.fail_open = settings.prompt_guard_fail_open

    async def check_prompt(self, text: str) -> PromptGuardResult:
        """Classify a prompt via /chat/completions with configurable fail-open behavior."""
        cleaned = text.strip()
        if not cleaned:
            return PromptGuardResult(is_safe=True, safety_level="skipped")
        if not self.base_url or not self.model:
            return PromptGuardResult(is_safe=self.fail_open, safety_level="error")

        started = time.perf_counter()
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [{"role": "user", "content": cleaned}],
            "temperature": 0.0,
            "max_tokens": DEFAULT_PROMPT_GUARD_MAX_TOKENS,
            "stream": False,
        }
        try:
            response = await self.http_client.post(
                f"{self.base_url}/chat/completions",
                headers=_auth_headers(self.api_key),
                json=payload,
                timeout=self.timeout_seconds,
            )
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            if response.status_code != 200:
                return PromptGuardResult(
                    is_safe=self.fail_open,
                    safety_level="error",
                    latency_ms=elapsed_ms,
                )
            choices = response.json().get("choices") or []
            raw = str((choices[0].get("message") or {}).get("content") or "") if choices else ""
            is_safe, level, categories = parse_qwen3guard_output(
                raw,
                block_controversial=self.block_controversial,
                fail_open=self.fail_open,
            )
            return PromptGuardResult(
                is_safe=is_safe,
                safety_level=level,
                categories=categories,
                latency_ms=elapsed_ms,
            )
        except Exception:
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            return PromptGuardResult(
                is_safe=self.fail_open,
                safety_level="error",
                latency_ms=elapsed_ms,
            )

    async def health_check(self) -> dict[str, Any]:
        """Verify OpenAI-compatible guard endpoint reachability."""
        if not self.base_url or not self.model:
            return {
                "status": "unhealthy",
                "provider": "openai_compatible",
                "base_url": self.base_url,
                "model": self.model,
                "detail": "PROMPT_GUARD_API_BASE_URL or PROMPT_GUARD_MODEL is missing",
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


class OllamaQwen3GuardProvider:
    """Local prompt safety evaluator powered by Qwen3Guard-Gen via Ollama /api/chat."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = (
            settings.prompt_guard_api_base_url.strip() or settings.ollama_base_url.strip()
        ).rstrip("/")
        self.api_key = settings.prompt_guard_api_key.strip()
        self.model = settings.prompt_guard_model.strip()
        self.timeout_seconds = settings.prompt_guard_timeout_seconds
        self.block_controversial = settings.prompt_guard_block_controversial
        self.fail_open = settings.prompt_guard_fail_open

    async def check_prompt(self, text: str) -> PromptGuardResult:
        """Classify a prompt into Safe / Controversial / Unsafe with fail-open guard."""
        cleaned = text.strip()
        if not cleaned:
            return PromptGuardResult(is_safe=True, safety_level="skipped")

        started = time.perf_counter()
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": [{"role": "user", "content": cleaned}],
            "stream": False,
            "think": False,
            "options": {
                "temperature": 0.0,
                "num_predict": DEFAULT_PROMPT_GUARD_MAX_TOKENS,
            },
        }
        try:
            response = await self.http_client.post(
                f"{self.base_url}/api/chat",
                headers=_auth_headers(self.api_key),
                json=payload,
                timeout=self.timeout_seconds,
            )
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            if response.status_code != 200:
                return PromptGuardResult(
                    is_safe=self.fail_open,
                    safety_level="error",
                    latency_ms=elapsed_ms,
                )
            raw = str((response.json().get("message") or {}).get("content") or "")
            is_safe, level, categories = parse_qwen3guard_output(
                raw,
                block_controversial=self.block_controversial,
                fail_open=self.fail_open,
            )
            return PromptGuardResult(
                is_safe=is_safe,
                safety_level=level,
                categories=categories,
                latency_ms=elapsed_ms,
            )
        except Exception:
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            return PromptGuardResult(
                is_safe=self.fail_open,
                safety_level="error",
                latency_ms=elapsed_ms,
            )

    async def health_check(self) -> dict[str, Any]:
        """Verify Ollama reachability and whether the Qwen3Guard model is pulled."""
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


def create_prompt_guard(
    http_client: httpx.AsyncClient,
    settings: Settings,
) -> PromptGuardProvider:
    """Factory creating configured prompt guard provider from Settings."""
    provider = settings.prompt_guard_provider
    if provider == "openai_compatible":
        return OpenAICompatiblePromptGuardProvider(http_client=http_client, settings=settings)
    if provider == "ollama" and settings.prompt_guard_model.strip():
        return OllamaQwen3GuardProvider(http_client=http_client, settings=settings)
    return DisabledPromptGuard()
