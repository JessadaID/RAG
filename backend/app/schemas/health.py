"""Pydantic v2 schemas for Settings & System Health."""

from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

ReasoningEffort = Literal["low", "medium", "high", "none"]
RerankerProviderLiteral = Literal["disabled", "http"]
LLMSubProviderLiteral = Literal["disabled", "openai_compatible", "ollama"]


def _normalize_http_url(value: str) -> str:
    cleaned = value.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("URL must start with http:// or https:// and include a valid host")
    return cleaned


def _normalize_non_empty(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Value must not be empty")
    return cleaned


class RuntimeSettingsValues(BaseModel):
    """Whitelisted Phase 1 + Phase 2 (39) runtime settings editable via the web UI."""

    # Core MVP (14)
    retrieval_min_vector_similarity: float = Field(ge=0.0, le=1.0)
    retrieval_exact_lexical_trgm_threshold: float = Field(ge=0.0, le=1.0)
    retrieval_min_reranker_score: float = Field(ge=0.0, le=1.0)
    llm_max_context_chars: int = Field(ge=500, le=32000)
    llm_max_history_message_chars: int = Field(ge=100, le=8000)
    llm_model: str = Field(min_length=1, max_length=200)
    llm_available_models: str = Field(max_length=2000)
    llm_reasoning_effort: ReasoningEffort
    no_context_refusal_enabled: bool
    reranker_provider: RerankerProviderLiteral
    prompt_guard_provider: LLMSubProviderLiteral
    query_rewriter_provider: LLMSubProviderLiteral
    contextualizer_provider: LLMSubProviderLiteral
    external_api_public_base_url: str = Field(min_length=1, max_length=500)

    # Advanced Tuning (25)
    ocr_render_dpi: int = Field(ge=72, le=400)
    ocr_timeout_seconds: float = Field(ge=10.0)
    llm_rate_limit_max_retries: int = Field(ge=0, le=5)
    llm_rate_limit_max_wait_seconds: float = Field(ge=0.0, le=60.0)
    query_rewriter_model: str = Field(max_length=200)
    query_rewriter_temperature: float = Field(ge=0.0, le=1.0)
    query_rewriter_max_tokens: int = Field(ge=32, le=1024)
    query_rewriter_timeout_seconds: float = Field(ge=0.5, le=30.0)
    query_rewriter_history_messages: int = Field(ge=0, le=20)
    query_rewriter_reasoning_effort: ReasoningEffort
    query_rewriter_fail_open: bool
    reranker_timeout_seconds: float = Field(ge=0.5, le=60.0)
    prompt_guard_model: str = Field(max_length=200)
    prompt_guard_timeout_seconds: float = Field(ge=0.2, le=30.0)
    prompt_guard_block_controversial: bool
    prompt_guard_fail_open: bool
    contextualizer_model: str = Field(max_length=200)
    contextualizer_temperature: float = Field(ge=0.0, le=1.0)
    contextualizer_max_tokens: int = Field(ge=32, le=512)
    contextualizer_timeout_seconds: float = Field(ge=1.0, le=60.0)
    contextualizer_concurrency: int = Field(ge=1, le=16)
    contextualizer_rate_limit_max_retries: int = Field(ge=0, le=5)
    contextualizer_rate_limit_max_wait_seconds: float = Field(ge=0.0, le=60.0)
    contextualizer_reasoning_effort: ReasoningEffort
    contextualizer_fail_open: bool

    @field_validator("llm_model")
    @classmethod
    def validate_llm_model(cls, value: str) -> str:
        return _normalize_non_empty(value)

    @field_validator(
        "llm_available_models",
        "query_rewriter_model",
        "prompt_guard_model",
        "contextualizer_model",
    )
    @classmethod
    def strip_optional_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("external_api_public_base_url")
    @classmethod
    def validate_public_base_url(cls, value: str) -> str:
        return _normalize_http_url(value)


class RuntimeSettingsUpdate(BaseModel):
    """Partial update payload: send a value to override, null to clear, or reset_all=true."""

    model_config = ConfigDict(extra="forbid")

    reset_all: bool = False
    # Core MVP (14)
    retrieval_min_vector_similarity: float | None = Field(default=None, ge=0.0, le=1.0)
    retrieval_exact_lexical_trgm_threshold: float | None = Field(default=None, ge=0.0, le=1.0)
    retrieval_min_reranker_score: float | None = Field(default=None, ge=0.0, le=1.0)
    llm_max_context_chars: int | None = Field(default=None, ge=500, le=32000)
    llm_max_history_message_chars: int | None = Field(default=None, ge=100, le=8000)
    llm_model: str | None = Field(default=None, min_length=1, max_length=200)
    llm_available_models: str | None = Field(default=None, max_length=2000)
    llm_reasoning_effort: ReasoningEffort | None = None
    no_context_refusal_enabled: bool | None = None
    reranker_provider: RerankerProviderLiteral | None = None
    prompt_guard_provider: LLMSubProviderLiteral | None = None
    query_rewriter_provider: LLMSubProviderLiteral | None = None
    contextualizer_provider: LLMSubProviderLiteral | None = None
    external_api_public_base_url: str | None = Field(default=None, min_length=1, max_length=500)

    # Advanced Tuning (25)
    ocr_render_dpi: int | None = Field(default=None, ge=72, le=400)
    ocr_timeout_seconds: float | None = Field(default=None, ge=10.0)
    llm_rate_limit_max_retries: int | None = Field(default=None, ge=0, le=5)
    llm_rate_limit_max_wait_seconds: float | None = Field(default=None, ge=0.0, le=60.0)
    query_rewriter_model: str | None = Field(default=None, max_length=200)
    query_rewriter_temperature: float | None = Field(default=None, ge=0.0, le=1.0)
    query_rewriter_max_tokens: int | None = Field(default=None, ge=32, le=1024)
    query_rewriter_timeout_seconds: float | None = Field(default=None, ge=0.5, le=30.0)
    query_rewriter_history_messages: int | None = Field(default=None, ge=0, le=20)
    query_rewriter_reasoning_effort: ReasoningEffort | None = None
    query_rewriter_fail_open: bool | None = None
    reranker_timeout_seconds: float | None = Field(default=None, ge=0.5, le=60.0)
    prompt_guard_model: str | None = Field(default=None, max_length=200)
    prompt_guard_timeout_seconds: float | None = Field(default=None, ge=0.2, le=30.0)
    prompt_guard_block_controversial: bool | None = None
    prompt_guard_fail_open: bool | None = None
    contextualizer_model: str | None = Field(default=None, max_length=200)
    contextualizer_temperature: float | None = Field(default=None, ge=0.0, le=1.0)
    contextualizer_max_tokens: int | None = Field(default=None, ge=32, le=512)
    contextualizer_timeout_seconds: float | None = Field(default=None, ge=1.0, le=60.0)
    contextualizer_concurrency: int | None = Field(default=None, ge=1, le=16)
    contextualizer_rate_limit_max_retries: int | None = Field(default=None, ge=0, le=5)
    contextualizer_rate_limit_max_wait_seconds: float | None = Field(default=None, ge=0.0, le=60.0)
    contextualizer_reasoning_effort: ReasoningEffort | None = None
    contextualizer_fail_open: bool | None = None

    @field_validator("llm_model")
    @classmethod
    def validate_llm_model(cls, value: str | None) -> str | None:
        return None if value is None else _normalize_non_empty(value)

    @field_validator(
        "llm_available_models",
        "query_rewriter_model",
        "prompt_guard_model",
        "contextualizer_model",
    )
    @classmethod
    def strip_optional_text(cls, value: str | None) -> str | None:
        return None if value is None else value.strip()

    @field_validator("external_api_public_base_url")
    @classmethod
    def validate_public_base_url(cls, value: str | None) -> str | None:
        return None if value is None else _normalize_http_url(value)


class RuntimeSettingsResponse(BaseModel):
    """Serialized effective runtime settings alongside .env defaults and override metadata."""

    effective: RuntimeSettingsValues
    defaults: RuntimeSettingsValues
    overridden_keys: list[str]
    updated_at: datetime | None = None


class ModelSettingsResponse(BaseModel):
    """Runtime model defaults and service configuration read from .env."""

    llm_default_model: str
    llm_available_models: list[str]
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
    llm: ComponentHealth
    reranker: ComponentHealth
    prompt_guard: ComponentHealth
    query_rewriter: ComponentHealth
    contextualizer: ComponentHealth
