"""Pydantic v2 schemas for Chat Sessions, Messages, Citations, and Streaming."""

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field


class CitationItem(BaseModel):
    """Source attribution entry returned alongside an assistant answer."""

    index: int
    document_id: UUID
    filename: str
    page_number: int
    page_end: int
    heading_path: str
    snippet: str
    parent_content: str
    score: float


class ChatSessionCreate(BaseModel):
    """Request body for creating a chat session."""

    title: str = Field(default="New Chat", min_length=1, max_length=255)
    model: str | None = None


class ChatMessageResponse(BaseModel):
    """Persisted message response."""

    id: UUID
    session_id: UUID
    role: str
    content: str
    rewritten_query: str | None = None
    citations: list[CitationItem] = Field(default_factory=list)
    latency_ms: int | None = None
    cache_hit: bool = False
    token_usage: dict[str, Any] | None = None
    created_at: datetime


class ChatSessionResponse(BaseModel):
    """Chat session summary."""

    id: UUID
    collection_id: UUID
    title: str
    model: str
    created_at: datetime
    updated_at: datetime


class ChatSessionDetailResponse(ChatSessionResponse):
    """Chat session including message history."""

    messages: list[ChatMessageResponse] = Field(default_factory=list)


class ChatStreamRequest(BaseModel):
    """Request payload for streaming a question in a chat session."""

    question: str = Field(min_length=1, max_length=4000)
    model: str | None = None
    temperature: float | None = Field(default=None, ge=0.0, le=1.0)
    max_tokens: int | None = Field(default=None, ge=128, le=8192)
    top_k: int | None = Field(default=None, ge=1, le=20)
    dense_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    lexical_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    use_reranker: bool | None = None
    use_cache: bool | None = None
