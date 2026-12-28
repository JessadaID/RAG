"""Pydantic v2 schemas for Settings & System Health."""

from typing import Any

from pydantic import BaseModel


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
    prompt_guard_api_base_url: str = ""
    no_context_refusal_enabled: bool = True
    query_rewriter_provider: str = "disabled"
    query_rewriter_model: str = ""
    query_rewriter_api_base_url: str = ""
    contextualizer_provider: str = "disabled"
    contextualizer_model: str = ""
    contextualizer_api_base_url: str = ""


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
    contextualizer: ComponentHealth
