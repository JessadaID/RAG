"""Pydantic v2 schemas for API Key Management and External RAG Query API."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.chat import CitationItem


class ApiKeyCreate(BaseModel):
    """Request body for creating a new external API token."""

    name: str = Field(min_length=1, max_length=120)
    system_name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    allowed_collection_ids: list[UUID] | None = None
    expires_at: datetime | None = None


class ApiKeyUpdate(BaseModel):
    """Request body for updating an existing API token."""

    name: str | None = Field(default=None, min_length=1, max_length=120)
    system_name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    allowed_collection_ids: list[UUID] | None = None
    clear_allowed_collections: bool = False
    is_active: bool | None = None
    expires_at: datetime | None = None
    clear_expires_at: bool = False


class ApiKeyResponse(BaseModel):
    """Masked API token metadata returned in list/detail endpoints."""

    id: UUID
    name: str
    system_name: str
    description: str | None = None
    token_prefix: str
    allowed_collection_ids: list[str] | None = None
    is_active: bool
    expires_at: datetime | None = None
    last_used_at: datetime | None = None
    request_count: int = 0
    total_tokens: int = 0
    created_at: datetime
    updated_at: datetime


class ApiKeyCreatedResponse(ApiKeyResponse):
    """Response returned ONCE on token creation containing plaintext token and snippets."""

    token: str
    env_snippet: str
    curl_snippet: str


class ExternalHistoryMessage(BaseModel):
    """Stateless conversation turn supplied by an external caller."""

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)


class ExternalQueryRequest(BaseModel):
    """External integration query payload (employee_id & branch also accepted via headers)."""

    question: str = Field(min_length=1, max_length=4000)
    collection_id: UUID | None = None
    collection_slug: str | None = Field(default=None, max_length=100)
    employee_id: str | None = Field(default=None, max_length=100)
    branch: str | None = Field(default=None, max_length=120)
    session_id: UUID | None = None
    history: list[ExternalHistoryMessage] = Field(default_factory=list, max_length=20)
    model: str | None = None
    temperature: float | None = Field(default=None, ge=0.0, le=1.0)
    max_tokens: int | None = Field(default=None, ge=128, le=8192)
    top_k: int | None = Field(default=None, ge=1, le=20)
    dense_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    lexical_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    use_reranker: bool | None = None


class ExternalQueryResponse(BaseModel):
    """Complete non-streaming JSON response returned to external systems."""

    answer: str
    rewritten_query: str
    citations: list[CitationItem] = Field(default_factory=list)
    guard_blocked: bool = False
    guard_categories: list[str] = Field(default_factory=list)
    no_context_refusal: bool = False
    model: str
    latency_ms: int
    rewrite_latency_ms: int = 0
    token_usage: dict[str, Any] | None = None
    session_id: UUID | None = None
    employee_id: str
    branch: str
    system_name: str
