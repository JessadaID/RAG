"""Pydantic v2 schemas for Documents, OCR Pages, and Progress."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field


class DocumentResponse(BaseModel):
    """Document list/detail representation."""

    id: UUID
    collection_id: UUID
    filename: str
    sha256_hash: str
    file_size_bytes: int
    status: str
    ocr_engine: str
    page_count: int
    chunk_count: int
    error_message: str | None
    arq_job_id: str | None
    created_at: datetime
    updated_at: datetime


class DocumentUploadResponse(BaseModel):
    """202 Accepted upload payload."""

    document_id: UUID
    job_id: str
    status: str
    filename: str


class DocumentProgressResponse(BaseModel):
    """Live ARQ + Redis OCR/indexing progress."""

    document_id: UUID
    status: str
    stage: str
    current_page: int = 0
    total_pages: int = 0
    percent: int = 0
    message: str = ""
    error_message: str | None = None


class DocumentPageResponse(BaseModel):
    """Single-page extracted OpenThai 2.1 Markdown."""

    page_number: int
    markdown_content: str
    char_count: int
    has_tables: bool
    has_math: bool
    ocr_duration_ms: int


class DocumentPageUpdateItem(BaseModel):
    """Single edited Markdown page payload."""

    page_number: int = Field(..., ge=1)
    markdown_content: str


class DocumentPagesUpdateRequest(BaseModel):
    """Batch Markdown page update payload triggering immediate indexing/re-indexing."""

    pages: list[DocumentPageUpdateItem] = Field(default_factory=list)
