"""Local prompt safety guard providers (disabled | ollama Qwen3Guard)."""

import re
import time
from typing import Any

import httpx

from app.core.config import DEFAULT_PROMPT_GUARD_MAX_TOKENS, Settings
from app.providers.base import PromptGuardProvider, PromptGuardResult

_SAFETY_RE = re.compile(r"Safety\s*:\s*(Safe|Controversial|Unsafe)", re.IGNORECASE)
_CATEGORIES_RE = re.compile(r"Categories\s*:\s*(.+)", re.IGNORECASE)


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


class DisabledPromptGuard:
    """No-op prompt guard used when PROMPT_GUARD_PROVIDER=disabled."""

    async def check_prompt(self, text: str) -> PromptGuardResult:
        _ = text
        return PromptGuardResult(is_safe=True, safety_level="skipped")

    async def health_check(self) -> dict[str, Any]:
        return {"status": "disabled", "provider": "disabled"}


class OllamaQwen3GuardProvider:
    """Local prompt safety evaluator powered by Qwen3Guard-Gen via Ollama /api/chat."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.base_url = settings.ollama_base_url.rstrip("/")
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
            response = await self.http_client.get(f"{self.base_url}/api/tags", timeout=5.0)
            if response.status_code != 200:
                return {
                    "status": "unhealthy",
                    "provider": "ollama",
                    "model": self.model,
                    "detail": f"HTTP {response.status_code}",
                }
            models = [m.get("name", "") for m in response.json().get("models", [])]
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
    if settings.prompt_guard_provider == "ollama" and settings.prompt_guard_model.strip():
        return OllamaQwen3GuardProvider(http_client=http_client, settings=settings)
    return DisabledPromptGuard()
