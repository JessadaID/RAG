"""Tool registry for discovery, validation, and per-collection resolution."""

import re
from typing import Any

from app.tools.base import BaseTool
from app.tools.datetime_tool import GetCurrentDateTimeTool

_TOOL_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


class ToolRegistry:
    """In-memory registry of available read-only backend tools."""

    def __init__(self) -> None:
        self._tools: dict[str, BaseTool] = {}

    def register(self, tool: BaseTool) -> None:
        """Register a tool after validating its name and uniqueness."""
        if not _TOOL_NAME_RE.match(tool.name):
            raise ValueError(
                f"Invalid tool name '{tool.name}'. Must match ^[a-zA-Z0-9_-]{{1,64}}$."
            )
        if tool.name in self._tools:
            raise ValueError(f"Tool '{tool.name}' is already registered.")
        self._tools[tool.name] = tool

    def get(self, name: str) -> BaseTool | None:
        """Return a registered tool by name, or None if not found."""
        return self._tools.get(name)

    def list_tools(self) -> list[BaseTool]:
        """Return all registered tools in registration order."""
        return list(self._tools.values())

    def get_metadata(self) -> list[dict[str, Any]]:
        """Return metadata dictionaries for all registered tools."""
        return [tool.to_metadata() for tool in self._tools.values()]

    def resolve_tools(self, enabled_names: list[str] | None) -> list[BaseTool]:
        """Resolve active tools for a collection (None means all registered tools)."""
        if enabled_names is None:
            return self.list_tools()

        resolved: list[BaseTool] = []
        seen: set[str] = set()
        for name in enabled_names:
            if name in seen:
                continue
            tool = self._tools.get(name)
            if tool is not None:
                resolved.append(tool)
                seen.add(name)
        return resolved

    def to_openai_tools(self, tools: list[BaseTool]) -> list[dict[str, Any]]:
        """Convert a list of tools into OpenAI/Groq tool definition dicts."""
        return [tool.to_openai_tool() for tool in tools]


def create_default_registry() -> ToolRegistry:
    """Create the application's default tool registry.

    Register new custom check tools here.
    """
    registry = ToolRegistry()
    registry.register(GetCurrentDateTimeTool())
    return registry
