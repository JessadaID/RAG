"""Base abstractions, context, and DTOs for read-only Python tools."""

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

import httpx
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings


@dataclass(slots=True)
class ToolContext:
    """Per-request dependencies passed safely into a tool's execute() method."""

    db_session: AsyncSession
    collection_id: UUID
    chat_session_id: UUID
    settings: Settings
    http_client: httpx.AsyncClient | None = None


@dataclass(slots=True)
class ToolExecutionResult:
    """Outcome of executing a single LLM tool call."""

    tool_call_id: str
    name: str
    arguments: dict[str, Any]
    status: Literal["success", "error", "timeout"]
    output: str
    error: str | None = None
    duration_ms: int = 0


def _clean_json_schema(schema: Any) -> Any:
    """Recursively strip redundant Pydantic 'title' fields for concise tool schemas."""
    if isinstance(schema, dict):
        cleaned: dict[str, Any] = {}
        for key, value in schema.items():
            if key == "title":
                continue
            cleaned[key] = _clean_json_schema(value)
        return cleaned
    if isinstance(schema, list):
        return [_clean_json_schema(item) for item in schema]
    return schema


class BaseTool(ABC):
    """Contract for extensible read-only tools invocable by the LLM."""

    name: str
    description: str
    args_schema: type[BaseModel]

    def to_openai_tool(self) -> dict[str, Any]:
        """Convert this tool to an OpenAI/Groq function-calling definition."""
        parameters = _clean_json_schema(self.args_schema.model_json_schema())
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": parameters,
            },
        }

    def to_metadata(self) -> dict[str, Any]:
        """Return public metadata for Settings/UI discovery."""
        return {
            "name": self.name,
            "description": self.description,
            "parameters": _clean_json_schema(self.args_schema.model_json_schema()),
        }

    @abstractmethod
    async def execute(self, args: Any, ctx: ToolContext) -> Any:
        """Execute the tool with validated Pydantic arguments and return JSON-serializable data."""
        ...
