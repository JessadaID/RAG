"""Pydantic v2 schemas for Settings & System Health."""

from typing import Any

from pydantic import BaseModel


class ModelSettingsResponse(BaseModel):
    """Runtime model defaults and cache configuration read from .env."""

    groq_default_model: str
    groq_available_models: list[str]
    embedding_model: str
    embedding_dimension: int
    ocr_model: str
    ocr_api_base_url: str
    cache_enabled: bool
    reranker_provider: str
    reranker_model: str
    prompt_guard_provider: str
    prompt_guard_model: str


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
    cache_stats: dict[str, Any]
