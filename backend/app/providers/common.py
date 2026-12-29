"""Shared HTTP, health-check, and text-cleanup helpers for AI providers."""

import re
from typing import Any

import httpx

_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_UNCLOSED_THINK_RE = re.compile(r"<think>.*$", re.DOTALL | re.IGNORECASE)
_CODE_FENCE_RE = re.compile(r"^```(?:text|markdown)?\s*(.*?)\s*```$", re.DOTALL | re.IGNORECASE)
_WHITESPACE_RE = re.compile(r"\s+")
_WRAPPING_QUOTES = "\"'`“”‘’"
_DEFAULT_HEALTH_TIMEOUT_SECONDS = 5.0


def build_auth_headers(api_key: str) -> dict[str, str]:
    """Return JSON headers with optional Bearer authorization."""
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def strip_llm_text_noise(
    raw_output: str,
    *,
    prefix_re: re.Pattern[str] | None = None,
) -> str:
    """Strip <think> blocks, code fences, optional prefixes, wrapping quotes, and extra spaces."""
    if not raw_output:
        return ""
    cleaned = _THINK_BLOCK_RE.sub("", raw_output)
    cleaned = _UNCLOSED_THINK_RE.sub("", cleaned).strip()

    fence_match = _CODE_FENCE_RE.match(cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    if prefix_re is not None:
        cleaned = prefix_re.sub("", cleaned).strip()
    cleaned = cleaned.strip(_WRAPPING_QUOTES).strip()
    if prefix_re is not None:
        cleaned = prefix_re.sub("", cleaned).strip()
    return _WHITESPACE_RE.sub(" ", cleaned).strip()


def _base_health_payload(
    *,
    status: str,
    base_url: str,
    model: str,
    provider: str | None,
    model_field: str,
    detail: str | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"status": status}
    if provider is not None:
        payload["provider"] = provider
    payload["base_url"] = base_url
    payload[model_field] = model
    if extra:
        payload.update(extra)
    if detail is not None:
        payload["detail"] = detail
    return payload


async def check_openai_models_health(
    http_client: httpx.AsyncClient,
    *,
    base_url: str,
    api_key: str,
    model: str,
    provider: str | None = None,
    model_field: str = "model",
    missing_detail: str = "",
    timeout: float = _DEFAULT_HEALTH_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Probe an OpenAI-compatible GET /models endpoint."""
    if not base_url or not model:
        return _base_health_payload(
            status="unhealthy",
            base_url=base_url,
            model=model,
            provider=provider,
            model_field=model_field,
            detail=missing_detail or "base_url or model is missing",
        )
    try:
        response = await http_client.get(
            f"{base_url}/models",
            headers=build_auth_headers(api_key),
            timeout=timeout,
        )
        if response.status_code == 200:
            return _base_health_payload(
                status="healthy",
                base_url=base_url,
                model=model,
                provider=provider,
                model_field=model_field,
            )
        return _base_health_payload(
            status="degraded",
            base_url=base_url,
            model=model,
            provider=provider,
            model_field=model_field,
            detail=f"HTTP {response.status_code}",
        )
    except Exception as exc:
        return _base_health_payload(
            status="unhealthy",
            base_url=base_url,
            model=model,
            provider=provider,
            model_field=model_field,
            detail=str(exc),
        )


async def check_ollama_model_health(
    http_client: httpx.AsyncClient,
    *,
    base_url: str,
    model: str,
    api_key: str = "",
    provider: str | None = None,
    missing_detail: str = "",
    timeout: float = _DEFAULT_HEALTH_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Probe an Ollama GET /api/tags endpoint and check whether model is available."""
    if not base_url or not model:
        return _base_health_payload(
            status="unhealthy",
            base_url=base_url,
            model=model,
            provider=provider,
            model_field="model",
            detail=missing_detail or "model is missing",
        )
    try:
        response = await http_client.get(
            f"{base_url}/api/tags",
            headers=build_auth_headers(api_key),
            timeout=timeout,
        )
        if response.status_code != 200:
            return _base_health_payload(
                status="unhealthy",
                base_url=base_url,
                model=model,
                provider=provider,
                model_field="model",
                detail=f"HTTP {response.status_code}",
            )
        models = [str(m.get("name", "")) for m in response.json().get("models", [])]
        target_prefix = model.split(":")[0]
        has_model = any(
            name == model or name.split(":")[0] == target_prefix for name in models
        )
        return _base_health_payload(
            status="healthy" if has_model else "degraded",
            base_url=base_url,
            model=model,
            provider=provider,
            model_field="model",
            extra={"model_available": has_model},
        )
    except Exception as exc:
        return _base_health_payload(
            status="unhealthy",
            base_url=base_url,
            model=model,
            provider=provider,
            model_field="model",
            detail=str(exc),
        )
