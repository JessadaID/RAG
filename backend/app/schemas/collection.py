"""Pydantic v2 schemas for Collections."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field

from app.core.config import (
    DEFAULT_CHILD_CHUNK_SIZE,
    DEFAULT_CHILD_OVERLAP,
    DEFAULT_COLLECTION_MAX_TOKENS,
    DEFAULT_COLLECTION_TOP_K,
    DEFAULT_PARENT_CHUNK_SIZE,
)


class CollectionSettings(BaseModel):
    """Per-collection RAG and Groq overrides."""

    groq_model: str | None = None
    temperature: float = Field(default=0.2, ge=0.0, le=1.0)
    max_tokens: int = Field(default=DEFAULT_COLLECTION_MAX_TOKENS, ge=128, le=8192)
    top_k: int = Field(default=DEFAULT_COLLECTION_TOP_K, ge=1, le=20)
    dense_weight: float = Field(default=0.6, ge=0.0, le=1.0)
    lexical_weight: float = Field(default=0.4, ge=0.0, le=1.0)
    use_reranker: bool = False
    use_tools: bool = False
    enabled_tools: list[str] | None = None
    parent_chunk_size: int = Field(default=DEFAULT_PARENT_CHUNK_SIZE, ge=400, le=6000)
    child_chunk_size: int = Field(default=DEFAULT_CHILD_CHUNK_SIZE, ge=150, le=2000)
    child_overlap: int = Field(default=DEFAULT_CHILD_OVERLAP, ge=0, le=400)


class CollectionCreate(BaseModel):
    """Request body for creating a new Knowledge Base collection."""

    name: str = Field(min_length=1, max_length=200)
    slug: str | None = Field(default=None, max_length=100)
    description: str | None = None
    settings: CollectionSettings = Field(default_factory=CollectionSettings)


class CollectionUpdate(BaseModel):
    """Request body for updating a collection or its RAG settings."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    settings: CollectionSettings | None = None


class CollectionResponse(BaseModel):
    """Serialized collection response."""

    id: UUID
    tenant_id: str
    slug: str
    name: str
    description: str | None
    settings: CollectionSettings
    document_count: int = 0
    created_at: datetime
    updated_at: datetime
