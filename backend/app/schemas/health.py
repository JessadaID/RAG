"""Pydantic v2 schemas for Settings & System Health."""

from typing import Any

from pydantic import BaseModel, Field


class ToolMetadataResponse(BaseModel):
    """Public metadata for a registered backend tool."""

    name: str
    description: str
    parameters: dict[str, Any]


class ModelSettingsResponse(BaseModel):
    """Runtime model defaults and service configuration read from .env."""

    groq_default_model: str
    groq_available_models: list[str]
    llm_api_base_url: str = ""
    embedding_model: str
    embedding_dimension: int
    ocr_model: str
    ocr_api_base_url: str
    reranker_provider: str
    reranker_model: str
    prompt_guard_provider: str
    prompt_guard_model: str
    query_rewriter_provider: str = "disabled"
    query_rewriter_model: str = ""
    query_rewriter_api_base_url: str = ""
    tools_enabled: bool = True
    tools_max_iterations: int = 5
    tools_timeout_seconds: float = 10.0
    available_tools: list[ToolMetadataResponse] = Field(default_factory=list)


class ComponentHealth(BaseModel):
    """Health report for a single subsystem."""

    status: str
    details: dict[str, Any]


class SystemHealthResponse(BaseModel):
    """Aggregated system health response."""

    status: str
    postgres: ComponentHealth
    redis: ComponentHealth
    arq_worker: ComponentHealth
    ocr_server: ComponentHealth
    ollama: ComponentHealth
    groq: ComponentHealth
    reranker: ComponentHealth
    prompt_guard: ComponentHealth
    query_rewriter: ComponentHealth
