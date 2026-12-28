"""Safe, timeout-bounded parallel executor for LLM tool calls."""

import asyncio
import json
import logging
import time
from typing import Any

from pydantic import BaseModel, ValidationError

from app.providers.base import LLMToolCall
from app.tools.base import ToolContext, ToolExecutionResult
from app.tools.registry import ToolRegistry

logger = logging.getLogger(__name__)


class ToolExecutor:
    """Validates, authorizes, executes, and truncates tool call outputs."""

    def __init__(
        self,
        registry: ToolRegistry,
        timeout_seconds: float = 10.0,
        max_output_chars: int = 4000,
    ) -> None:
        self.registry = registry
        self.timeout_seconds = timeout_seconds
        self.max_output_chars = max_output_chars

    def _serialize_and_truncate(self, value: Any) -> str:
        if isinstance(value, BaseModel):
            raw = json.dumps(value.model_dump(mode="json"), ensure_ascii=False)
        elif isinstance(value, str):
            raw = value
        else:
            raw = json.dumps(value, ensure_ascii=False, default=str)

        if len(raw) > self.max_output_chars:
            return raw[: self.max_output_chars] + "\n... [truncated]"
        return raw

    def _error_result(
        self,
        tool_call_id: str,
        name: str,
        arguments: dict[str, Any],
        error_msg: str,
        started: float,
        status: str = "error",
    ) -> ToolExecutionResult:
        duration_ms = int((time.perf_counter() - started) * 1000)
        payload = json.dumps({"error": error_msg}, ensure_ascii=False)
        return ToolExecutionResult(
            tool_call_id=tool_call_id,
            name=name,
            arguments=arguments,
            status="timeout" if status == "timeout" else "error",
            output=payload,
            error=error_msg,
            duration_ms=duration_ms,
        )

    async def execute_one(
        self,
        tool_call_id: str,
        name: str,
        raw_arguments: str,
        allowed_names: set[str],
        ctx: ToolContext,
    ) -> ToolExecutionResult:
        """Validate and execute a single tool call with timeout and error isolation."""
        started = time.perf_counter()
        tool = self.registry.get(name) if name in allowed_names else None
        if tool is None:
            return self._error_result(
                tool_call_id,
                name,
                {},
                f"Tool '{name}' is not available.",
                started,
            )

        stripped = raw_arguments.strip()
        if not stripped:
            parsed_args: Any = {}
        else:
            try:
                parsed_args = json.loads(stripped)
            except json.JSONDecodeError as exc:
                return self._error_result(
                    tool_call_id,
                    name,
                    {"_raw": raw_arguments[:300]},
                    f"Invalid JSON arguments: {exc.msg}",
                    started,
                )

        if not isinstance(parsed_args, dict):
            return self._error_result(
                tool_call_id,
                name,
                {},
                "Tool arguments must be a JSON object.",
                started,
            )

        try:
            validated_args = tool.args_schema.model_validate(parsed_args)
        except ValidationError as exc:
            first_err = exc.errors()[0] if exc.errors() else {"msg": str(exc)}
            loc = ".".join(str(p) for p in first_err.get("loc", ()))
            detail = f"{loc}: {first_err.get('msg')}" if loc else str(first_err.get("msg"))
            return self._error_result(
                tool_call_id,
                name,
                parsed_args,
                f"Argument validation failed: {detail[:200]}",
                started,
            )

        try:
            raw_result = await asyncio.wait_for(
                tool.execute(validated_args, ctx),
                timeout=self.timeout_seconds,
            )
        except TimeoutError:
            return self._error_result(
                tool_call_id,
                name,
                parsed_args,
                f"Tool '{name}' timed out after {self.timeout_seconds}s",
                started,
                status="timeout",
            )
        except Exception as exc:
            logger.warning("Tool '%s' failed during execution: %s", name, exc, exc_info=True)
            return self._error_result(
                tool_call_id,
                name,
                parsed_args,
                f"{type(exc).__name__}: {str(exc)[:200]}",
                started,
            )

        duration_ms = int((time.perf_counter() - started) * 1000)
        return ToolExecutionResult(
            tool_call_id=tool_call_id,
            name=name,
            arguments=parsed_args,
            status="success",
            output=self._serialize_and_truncate(raw_result),
            error=None,
            duration_ms=duration_ms,
        )

    async def execute_many(
        self,
        calls: list[LLMToolCall],
        allowed_names: set[str],
        ctx: ToolContext,
    ) -> list[ToolExecutionResult]:
        """Execute a batch of tool calls concurrently while preserving call order."""
        return list(
            await asyncio.gather(
                *(
                    self.execute_one(call.id, call.name, call.arguments, allowed_names, ctx)
                    for call in calls
                )
            )
        )
