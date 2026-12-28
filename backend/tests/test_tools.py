"""Tests for ToolRegistry, ToolExecutor, GetCurrentDateTimeTool, and Groq tool_calls parsing."""

import asyncio
import json
from typing import Any
from uuid import uuid4

import httpx
import pytest
from pydantic import BaseModel, Field

from app.core.config import Settings
from app.core.exceptions import ToolUseFailedError
from app.providers.base import LLMToolCall
from app.providers.llm import GroqLLMProvider, ToolCallAccumulator
from app.tools import (
    BaseTool,
    GetCurrentDateTimeTool,
    ToolContext,
    ToolExecutor,
    ToolRegistry,
    create_default_registry,
)


class _EchoArgs(BaseModel):
    query: str = Field(description="Search query string")
    limit: int = Field(default=3, ge=1, le=10)


class _EchoTool(BaseTool):
    name = "echo_check"
    description = "Echo arguments for testing"
    args_schema = _EchoArgs

    async def execute(self, args: _EchoArgs, ctx: ToolContext) -> dict[str, Any]:
        _ = ctx
        return {"echo": args.query, "limit": args.limit}


class _SlowToolArgs(BaseModel):
    delay: float = Field(default=0.2)


class _SlowTool(BaseTool):
    name = "slow_check"
    description = "Sleeps longer than executor timeout"
    args_schema = _SlowToolArgs

    async def execute(self, args: _SlowToolArgs, ctx: ToolContext) -> dict[str, Any]:
        _ = ctx
        await asyncio.sleep(args.delay)
        return {"ok": True}


class _FailingTool(BaseTool):
    name = "failing_check"
    description = "Always raises RuntimeError"
    args_schema = _EchoArgs

    async def execute(self, args: _EchoArgs, ctx: ToolContext) -> dict[str, Any]:
        _ = (args, ctx)
        raise RuntimeError("upstream service down")


def _make_ctx() -> ToolContext:
    return ToolContext(
        db_session=None,  # type: ignore[arg-type]
        collection_id=uuid4(),
        chat_session_id=uuid4(),
        settings=Settings(),
    )


def test_tool_registry_validation_and_resolution() -> None:
    registry = ToolRegistry()
    echo = _EchoTool()
    registry.register(echo)

    with pytest.raises(ValueError, match="already registered"):
        registry.register(echo)

    class _BadNameTool(_EchoTool):
        name = "bad name with spaces"

    with pytest.raises(ValueError, match="Invalid tool name"):
        registry.register(_BadNameTool())

    schema = echo.to_openai_tool()
    assert schema["type"] == "function"
    assert schema["function"]["name"] == "echo_check"
    params_str = json.dumps(schema["function"]["parameters"])
    assert '"title"' not in params_str

    assert [t.name for t in registry.resolve_tools(None)] == ["echo_check"]
    assert [t.name for t in registry.resolve_tools(["missing", "echo_check", "echo_check"])] == [
        "echo_check"
    ]
    assert registry.resolve_tools([]) == []


async def test_get_current_datetime_tool_and_invalid_timezone() -> None:
    tool = GetCurrentDateTimeTool()
    ctx = _make_ctx()

    res = await tool.execute(tool.args_schema(timezone="Asia/Bangkok"), ctx)
    assert res["timezone"] == "Asia/Bangkok"
    assert res["buddhist_year"] >= 2568
    assert len(res["date"]) == 10

    with pytest.raises(ValueError, match="Unknown timezone"):
        await tool.execute(tool.args_schema(timezone="Invalid/Nowhere"), ctx)


async def test_tool_executor_handles_success_errors_timeout_and_truncation() -> None:
    registry = create_default_registry()
    registry.register(_EchoTool())
    registry.register(_SlowTool())
    registry.register(_FailingTool())

    executor = ToolExecutor(registry, timeout_seconds=0.05, max_output_chars=40)
    ctx = _make_ctx()
    allowed = {"get_current_datetime", "echo_check", "slow_check", "failing_check"}

    # 1. Empty args string defaults to {} for default-arg tools
    dt_res = await executor.execute_one("c1", "get_current_datetime", "", allowed, ctx)
    assert dt_res.status == "success"
    assert dt_res.output.endswith("... [truncated]")

    # 2. Malformed JSON
    bad_json = await executor.execute_one("c2", "echo_check", "{broken", allowed, ctx)
    assert bad_json.status == "error"
    assert "Invalid JSON" in (bad_json.error or "")

    # 3. Pydantic validation failure
    bad_args = await executor.execute_one("c3", "echo_check", '{"limit": 99}', allowed, ctx)
    assert bad_args.status == "error"
    assert "validation failed" in (bad_args.error or "").lower()

    # 4. Unauthorized tool name
    disallowed = await executor.execute_one("c4", "echo_check", '{"query": "hi"}', set(), ctx)
    assert disallowed.status == "error"
    assert "not available" in (disallowed.error or "")

    # 5. Timeout
    timed_out = await executor.execute_one("c5", "slow_check", '{"delay": 0.2}', allowed, ctx)
    assert timed_out.status == "timeout"

    # 6. Uncaught exception sanitized
    failed = await executor.execute_one("c6", "failing_check", '{"query": "x"}', allowed, ctx)
    assert failed.status == "error"
    assert "RuntimeError" in (failed.error or "")

    # 7. Parallel execute_many preserves order
    batch = await executor.execute_many(
        [
            LLMToolCall(id="b1", name="echo_check", arguments='{"query": "one"}'),
            LLMToolCall(id="b2", name="echo_check", arguments='{"query": "two"}'),
        ],
        allowed,
        ctx,
    )
    assert [b.tool_call_id for b in batch] == ["b1", "b2"]
    assert all(b.status == "success" for b in batch)


def test_tool_call_accumulator_interleaved_parallel_chunks() -> None:
    acc = ToolCallAccumulator()
    acc.feed([{"index": 0, "id": "call_a", "function": {"name": "tool_one", "arguments": '{"a":'}}])
    acc.feed([{"index": 1, "id": "call_b", "function": {"name": "tool_two", "arguments": '{"b":'}}])
    acc.feed([{"index": 0, "function": {"arguments": " 1}"}}])
    acc.feed([{"index": 1, "function": {"arguments": " 2}"}}])

    assert acc.has_calls() is True
    calls = acc.build_and_clear()
    assert acc.has_calls() is False
    assert calls == [
        LLMToolCall(id="call_a", name="tool_one", arguments='{"a": 1}'),
        LLMToolCall(id="call_b", name="tool_two", arguments='{"b": 2}'),
    ]


async def test_groq_provider_streams_tool_calls_and_detects_tool_use_failed() -> None:
    sse_lines = [
        "data: "
        + json.dumps(
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "id": "call_1",
                                    "function": {
                                        "name": "get_current_datetime",
                                        "arguments": '{"timezone": ',
                                    },
                                }
                            ]
                        }
                    }
                ]
            }
        ),
        "data: "
        + json.dumps(
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {"index": 0, "function": {"arguments": '"Asia/Bangkok"}'}}
                            ]
                        }
                    }
                ]
            }
        ),
        "data: "
        + json.dumps(
            {
                "choices": [{"delta": {}, "finish_reason": "tool_calls"}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            }
        ),
        "data: [DONE]",
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        if payload.get("tools") == [{"type": "broken"}]:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": "Failed to call a function",
                        "code": "tool_use_failed",
                        "failed_generation": "<function=bad>{}</function>",
                    }
                },
            )
        body = "\n".join(sse_lines) + "\n"
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        provider = GroqLLMProvider(client, Settings(groq_api_key="test-key"))
        chunks = [
            chunk
            async for chunk in provider.stream_chat(
                [{"role": "user", "content": "now?"}],
                tools=[{"type": "function", "function": {"name": "get_current_datetime"}}],
                tool_choice="auto",
            )
        ]

        assert len(chunks) == 1
        assert chunks[0].finish_reason == "tool_calls"
        assert chunks[0].usage == {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        assert chunks[0].tool_calls == [
            LLMToolCall(
                id="call_1",
                name="get_current_datetime",
                arguments='{"timezone": "Asia/Bangkok"}',
            )
        ]

        with pytest.raises(ToolUseFailedError) as exc_info:
            async for _ in provider.stream_chat(
                [{"role": "user", "content": "fail"}],
                tools=[{"type": "broken"}],
            ):
                pass
        assert exc_info.value.failed_generation == "<function=bad>{}</function>"
