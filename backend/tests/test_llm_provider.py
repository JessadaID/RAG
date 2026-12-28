"""Tests for GroqLLMProvider reasoning_effort injection and 429 Retry-After handling."""

import json

import httpx
import pytest

from app.core.config import Settings
from app.core.exceptions import RateLimitError
from app.providers.llm import (
    GroqLLMProvider,
    is_hard_request_limit_exceeded,
    parse_retry_after_seconds,
    supports_reasoning_effort,
)


def test_reasoning_effort_and_rate_limit_helpers() -> None:
    assert supports_reasoning_effort("openai/gpt-oss-120b") is True
    assert supports_reasoning_effort("openai/gpt-oss-20b") is True
    assert supports_reasoning_effort("llama-3.3-70b-versatile") is False

    headers = httpx.Headers({"Retry-After": "3.5"})
    assert parse_retry_after_seconds(headers, "") == pytest.approx(3.5)
    assert parse_retry_after_seconds(
        httpx.Headers(), "Please try again in 450ms."
    ) == pytest.approx(0.45)
    assert parse_retry_after_seconds(
        httpx.Headers(), "Please try again in 2.5s."
    ) == pytest.approx(2.5)
    assert parse_retry_after_seconds(httpx.Headers(), "no hint") is None

    assert is_hard_request_limit_exceeded("Limit 8000, Used 0, Requested 9500") is True
    assert is_hard_request_limit_exceeded("Limit 8000, Used 3610, Requested 4500") is False


async def test_groq_provider_sends_reasoning_effort_only_for_supported_models() -> None:
    captured_payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        sse = (
            'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\n'
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"total_tokens":5}}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=sse.encode("utf-8"))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = GroqLLMProvider(
            client,
            Settings(groq_api_key="test-key", groq_reasoning_effort="low"),
        )
        chunks_oss = [
            c
            async for c in provider.stream_chat(
                [{"role": "user", "content": "hi"}],
                model="openai/gpt-oss-120b",
            )
        ]
        assert any(c.delta == "ok" for c in chunks_oss)
        assert captured_payloads[0]["reasoning_effort"] == "low"

        _ = [
            c
            async for c in provider.stream_chat(
                [{"role": "user", "content": "hi"}],
                model="llama-3.3-70b-versatile",
            )
        ]
        assert "reasoning_effort" not in captured_payloads[1]


async def test_groq_provider_retries_transient_429_and_fails_fast_on_hard_limit() -> None:
    transient_attempts = 0

    def transient_handler(request: httpx.Request) -> httpx.Response:
        nonlocal transient_attempts
        _ = request
        transient_attempts += 1
        if transient_attempts == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "0"},
                json={
                    "error": {
                        "message": "Limit 8000, Used 3600, Requested 4500. Please try again in 5ms."
                    }
                },
            )
        sse = (
            'data: {"choices":[{"delta":{"content":"recovered"},"finish_reason":"stop"}]}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=sse.encode("utf-8"))

    async with httpx.AsyncClient(transport=httpx.MockTransport(transient_handler)) as client:
        provider = GroqLLMProvider(
            client,
            Settings(
                groq_api_key="test-key",
                groq_rate_limit_max_retries=2,
                groq_rate_limit_max_wait_seconds=5.0,
            ),
        )
        chunks = [
            c async for c in provider.stream_chat([{"role": "user", "content": "hi"}])
        ]
        assert transient_attempts == 2
        assert "".join(c.delta for c in chunks if c.delta) == "recovered"

    hard_attempts = 0
    long_msg = (
        '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` '
        "on tokens per minute (TPM): Limit 8000, Used 0, Requested 9200. "
        + ("x" * 220)
        + '"}}'
    )

    def hard_handler(request: httpx.Request) -> httpx.Response:
        nonlocal hard_attempts
        _ = request
        hard_attempts += 1
        return httpx.Response(429, headers={"Retry-After": "1"}, text=long_msg)

    async with httpx.AsyncClient(transport=httpx.MockTransport(hard_handler)) as client:
        provider = GroqLLMProvider(
            client,
            Settings(
                groq_api_key="test-key",
                groq_rate_limit_max_retries=2,
                groq_rate_limit_max_wait_seconds=5.0,
            ),
        )
        with pytest.raises(RateLimitError) as exc_info:
            _ = [c async for c in provider.stream_chat([{"role": "user", "content": "hi"}])]
        assert hard_attempts == 1
        assert "Requested 9200" in exc_info.value.message
        assert len(exc_info.value.message) > 220


async def test_llm_env_vars_override_legacy_groq_and_allow_local_no_key() -> None:
    captured_headers: list[httpx.Headers] = []
    captured_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_urls.append(str(request.url))
        captured_headers.append(request.headers)
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "local-llm"}]})
        sse = (
            'data: {"choices":[{"delta":{"content":"local ok"},"finish_reason":"stop"}]}\n\n'
            "data: [DONE]\n\n"
        )
        return httpx.Response(200, content=sse.encode("utf-8"))

    settings = Settings(
        groq_api_base_url="https://api.groq.com/openai/v1",
        groq_api_key="legacy-key",
        groq_model="legacy-model",
        llm_api_base_url="http://localhost:8080/v1",
        llm_api_key="",
        llm_model="local-llm",
        llm_available_models="local-llm,local-fast",
    )
    assert settings.effective_llm_api_base_url == "http://localhost:8080/v1"
    assert settings.effective_llm_model == "local-llm"
    assert settings.effective_llm_available_models_list == ["local-llm", "local-fast"]

    local_only_settings = Settings(
        groq_api_key="",
        llm_api_base_url="http://localhost:8080/v1",
        llm_api_key="",
        llm_model="local-llm",
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = GroqLLMProvider(client, local_only_settings)
        chunks = [c async for c in provider.stream_chat([{"role": "user", "content": "hi"}])]
        assert "".join(c.delta for c in chunks if c.delta) == "local ok"
        assert captured_urls[0] == "http://localhost:8080/v1/chat/completions"
        assert "authorization" not in captured_headers[0]

        health = await provider.health_check()
        assert health["status"] == "healthy"
        assert health["base_url"] == "http://localhost:8080/v1"
