"""Tests for LLM QueryRewriter providers, sanitization, fail-open, and health checks."""

import json

import httpx
import pytest

from app.core.config import MAX_REWRITTEN_QUERY_CHARS, Settings
from app.core.exceptions import ProviderError
from app.providers.query_rewriter import (
    DisabledQueryRewriter,
    OllamaQueryRewriter,
    OpenAICompatibleQueryRewriter,
    create_query_rewriter,
    sanitize_rewritten_query,
)


def test_sanitize_rewritten_query_strips_noise_and_enforces_bounds() -> None:
    assert (
        sanitize_rewritten_query(
            "<think>reasoning here</think>\nRewritten Query: \"นโยบายการลาป่วย พนักงาน\"",
            "fallback",
        )
        == "นโยบายการลาป่วย พนักงาน"
    )
    assert (
        sanitize_rewritten_query("```text\nคำค้น: การเบิกค่าเดินทาง\n```", "fallback")
        == "การเบิกค่าเดินทาง"
    )
    assert sanitize_rewritten_query("<think>unclosed", "fallback query") == "fallback query"
    assert sanitize_rewritten_query("   ", "fallback query") == "fallback query"
    assert (
        sanitize_rewritten_query("x" * (MAX_REWRITTEN_QUERY_CHARS + 10), "fallback query")
        == "fallback query"
    )


async def test_disabled_query_rewriter_passes_through() -> None:
    rewriter = DisabledQueryRewriter()
    res = await rewriter.rewrite_query("  นโยบายการลาป่วย  ", [])
    assert res.rewritten_query == "นโยบายการลาป่วย"
    assert res.was_rewritten is False
    assert res.fallback_used is False
    assert (await rewriter.health_check())["status"] == "disabled"


async def test_openai_compatible_rewriter_supports_local_no_key_and_history() -> None:
    captured: list[tuple[httpx.Request, dict[str, object]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "local-rewriter"}]})
        payload = json.loads(request.content.decode("utf-8"))
        captured.append((request, payload))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "เอกสารที่ต้องใช้สำหรับการลาป่วยของพนักงาน",
                        }
                    }
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        settings = Settings(
            query_rewriter_provider="openai_compatible",
            query_rewriter_api_base_url="http://localhost:9000/v1",
            query_rewriter_api_key="",
            query_rewriter_model="openai/gpt-oss-20b",
            query_rewriter_reasoning_effort="low",
        )
        rewriter = OpenAICompatibleQueryRewriter(client, settings)
        result = await rewriter.rewrite_query(
            "ต้องใช้เอกสารอะไรบ้าง?",
            [{"role": "user", "content": "นโยบายการลาป่วย"}],
        )

        assert result.rewritten_query == "เอกสารที่ต้องใช้สำหรับการลาป่วยของพนักงาน"
        assert result.was_rewritten is True
        assert result.fallback_used is False

        req, body = captured[0]
        assert "authorization" not in req.headers
        assert body["reasoning_effort"] == "low"
        assert body["stream"] is False
        assert "นโยบายการลาป่วย" in str(body["messages"])

        health = await rewriter.health_check()
        assert health["status"] == "healthy"
        assert health["base_url"] == "http://localhost:9000/v1"


async def test_openai_compatible_rewriter_fail_open_and_fail_closed() -> None:
    def failing_handler(request: httpx.Request) -> httpx.Response:
        if "timeout" in request.content.decode("utf-8"):
            raise httpx.ReadTimeout("timeout", request=request)
        return httpx.Response(500, text="server error")

    async with httpx.AsyncClient(transport=httpx.MockTransport(failing_handler)) as client:
        fail_open_rw = OpenAICompatibleQueryRewriter(
            client,
            Settings(
                query_rewriter_provider="openai_compatible",
                query_rewriter_api_base_url="http://localhost:9000/v1",
                query_rewriter_model="rewriter-1",
                query_rewriter_fail_open=True,
            ),
        )
        res_500 = await fail_open_rw.rewrite_query("คำถามเดิม", [])
        assert res_500.rewritten_query == "คำถามเดิม"
        assert res_500.fallback_used is True
        assert res_500.was_rewritten is False

        res_to = await fail_open_rw.rewrite_query("timeout query", [])
        assert res_to.rewritten_query == "timeout query"
        assert res_to.fallback_used is True

        fail_closed_rw = OpenAICompatibleQueryRewriter(
            client,
            Settings(
                query_rewriter_provider="openai_compatible",
                query_rewriter_api_base_url="http://localhost:9000/v1",
                query_rewriter_model="rewriter-1",
                query_rewriter_fail_open=False,
            ),
        )
        with pytest.raises(ProviderError):
            await fail_closed_rw.rewrite_query("คำถามเดิม", [])


async def test_ollama_query_rewriter_and_factory() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{"name": "qwen3:1.7b"}]})
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                json={"message": {"content": "อัตราค่าเบี้ยเลี้ยงเดินทางต่างจังหวัด"}},
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        settings = Settings(
            query_rewriter_provider="ollama",
            query_rewriter_model="qwen3:1.7b",
            ollama_base_url="http://localhost:11434",
        )
        rewriter = create_query_rewriter(client, settings)
        assert isinstance(rewriter, OllamaQueryRewriter)

        res = await rewriter.rewrite_query("เบิกเดินทางต่างจังหวัดได้เท่าไหร่ครับ", [])
        assert res.rewritten_query == "อัตราค่าเบี้ยเลี้ยงเดินทางต่างจังหวัด"
        assert res.was_rewritten is True

        health = await rewriter.health_check()
        assert health["status"] == "healthy"
        assert health["model_available"] is True

        disabled = create_query_rewriter(client, Settings(query_rewriter_provider="disabled"))
        assert isinstance(disabled, DisabledQueryRewriter)
