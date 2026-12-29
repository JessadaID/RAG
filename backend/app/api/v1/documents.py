"""Document upload, ARQ progress, OCR Markdown preview, reindex, download, and delete APIs."""

from pathlib import Path
from uuid import UUID, uuid4

from arq.connections import ArqRedis
from arq.jobs import Job, JobStatus
from fastapi import APIRouter, Depends, File, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_settings, get_arq_pool, get_db, get_progress_store, get_storage
from app.core.config import MAX_UPLOAD_SIZE_BYTES, Settings
from app.core.exceptions import NotFoundError, ValidationError
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.models import Collection, Document, DocumentPage
from app.schemas.document import (
    DocumentPageResponse,
    DocumentProgressResponse,
    DocumentResponse,
    DocumentUploadResponse,
)

router = APIRouter(tags=["Documents"])

UPLOAD_READ_CHUNK_BYTES = 1024 * 1024


async def _read_upload_bounded(file: UploadFile, max_bytes: int) -> bytes:
    """Read an uploaded file in chunks and abort as soon as it exceeds max_bytes."""
    buf = bytearray()
    while True:
        chunk = await file.read(UPLOAD_READ_CHUNK_BYTES)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > max_bytes:
            raise ValidationError("PDF exceeds maximum allowed upload size (50 MB).")
    return bytes(buf)


def _to_document_response(doc: Document) -> DocumentResponse:
    return DocumentResponse(
        id=doc.id,
        collection_id=doc.collection_id,
        filename=doc.filename,
        sha256_hash=doc.sha256_hash,
        file_size_bytes=doc.file_size_bytes,
        status=doc.status,
        ocr_engine=doc.ocr_engine,
        page_count=doc.page_count,
        chunk_count=doc.chunk_count,
        error_message=doc.error_message,
        arq_job_id=doc.arq_job_id,
        created_at=doc.created_at,
        updated_at=doc.updated_at,
    )


@router.get("/collections/{collection_id}/documents", response_model=list[DocumentResponse])
async def list_documents(
    collection_id: UUID,
    session: AsyncSession = Depends(get_db),
) -> list[DocumentResponse]:
    """List documents inside a collection."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")
    result = await session.execute(
        select(Document)
        .where(Document.collection_id == collection_id)
        .order_by(Document.created_at.desc())
    )
    return [_to_document_response(doc) for doc in result.scalars().all()]


@router.post(
    "/collections/{collection_id}/documents/upload",
    response_model=DocumentUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_document(
    collection_id: UUID,
    file: UploadFile = File(...),
    session: AsyncSession = Depends(get_db),
    storage: LocalStorageService = Depends(get_storage),
    arq_pool: ArqRedis = Depends(get_arq_pool),
    progress_store: JobProgressStore = Depends(get_progress_store),
    settings: Settings = Depends(get_app_settings),
) -> DocumentUploadResponse:
    """Validate and store PDF on Local Disk, then enqueue ARQ OpenThai 2.1 OCR job."""
    col = await session.get(Collection, collection_id)
    if col is None:
        raise NotFoundError(f"Collection {collection_id} not found.")

    filename = Path(file.filename or "").name.strip()
    if not filename or not filename.lower().endswith(".pdf"):
        raise ValidationError("Only .pdf files are supported.")

    data = await _read_upload_bounded(file, MAX_UPLOAD_SIZE_BYTES)
    if not data:
        raise ValidationError("Uploaded PDF file is empty.")
    if not data.startswith(b"%PDF"):
        raise ValidationError("Invalid PDF file header.")

    doc_id = uuid4()
    job_id = f"ingest-{doc_id}"
    pdf_path, sha256_hex, size_bytes = storage.save_pdf_bytes(collection_id, doc_id, data)

    old_id: UUID | None = None
    doc = Document(
        id=doc_id,
        collection_id=collection_id,
        filename=filename,
        sha256_hash=sha256_hex,
        file_size_bytes=size_bytes,
        storage_path=str(pdf_path),
        status="queued",
        ocr_engine=settings.ocr_model,
        arq_job_id=job_id,
    )
    try:
        # Auto-replace existing document with the same filename atomically after disk write.
        existing = await session.scalar(
            select(Document).where(
                Document.collection_id == collection_id,
                Document.filename == filename,
            )
        )
        if existing is not None:
            old_id = existing.id
            await session.delete(existing)
            await session.flush()

        session.add(doc)
        await session.commit()
    except Exception:
        await session.rollback()
        storage.delete_document_dir(collection_id, doc_id)
        raise

    if old_id is not None:
        storage.delete_document_dir(collection_id, old_id)

    await progress_store.set_job_progress(
        job_id,
        {
            "status": "queued",
            "stage": "queued",
            "current_page": 0,
            "total_pages": 0,
            "percent": 0,
            "message": "Waiting for ARQ worker",
            "error_message": None,
        },
    )
    try:
        await arq_pool.enqueue_job("ingest_document_job", str(doc_id), _job_id=job_id)
    except Exception as exc:
        doc.status = "failed"
        doc.error_message = str(exc)
        await session.commit()
        await progress_store.set_job_progress(
            job_id,
            {
                "status": "failed",
                "stage": "failed",
                "current_page": 0,
                "total_pages": 0,
                "percent": 0,
                "message": "Failed to enqueue ingestion job",
                "error_message": str(exc),
            },
        )
        raise

    return DocumentUploadResponse(
        document_id=doc.id,
        job_id=job_id,
        status=doc.status,
        filename=doc.filename,
    )


@router.get("/documents/{document_id}/progress", response_model=DocumentProgressResponse)
async def get_document_progress(
    document_id: UUID,
    session: AsyncSession = Depends(get_db),
    progress_store: JobProgressStore = Depends(get_progress_store),
    arq_pool: ArqRedis = Depends(get_arq_pool),
) -> DocumentProgressResponse:
    """Return granular OCR/chunking/embedding progress for a document."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")

    if doc.status == "ready":
        return DocumentProgressResponse(
            document_id=doc.id,
            status="ready",
            stage="complete",
            current_page=doc.page_count,
            total_pages=doc.page_count,
            percent=100,
            message=f"Ready ({doc.page_count} pages, {doc.chunk_count} chunks)",
        )
    if doc.status == "failed":
        return DocumentProgressResponse(
            document_id=doc.id,
            status="failed",
            stage="failed",
            percent=0,
            message="Processing failed",
            error_message=doc.error_message,
        )

    progress = await progress_store.get_job_progress(doc.arq_job_id) if doc.arq_job_id else None
    if progress is not None:
        return DocumentProgressResponse(
            document_id=doc.id,
            status=str(progress.get("status", doc.status)),
            stage=str(progress.get("stage", doc.status)),
            current_page=int(progress.get("current_page", 0)),
            total_pages=int(progress.get("total_pages", 0)),
            percent=int(progress.get("percent", 0)),
            message=str(progress.get("message", "")),
            error_message=progress.get("error_message"),
        )

    arq_stage = doc.status
    if doc.arq_job_id:
        job = Job(doc.arq_job_id, arq_pool)
        job_status = await job.status()
        if job_status != JobStatus.not_found:
            arq_stage = job_status.value

    return DocumentProgressResponse(
        document_id=doc.id,
        status=doc.status,
        stage=arq_stage,
        percent=0,
        message="Waiting in queue",
    )


@router.get("/documents/{document_id}/pages", response_model=list[DocumentPageResponse])
async def get_document_pages(
    document_id: UUID,
    session: AsyncSession = Depends(get_db),
) -> list[DocumentPageResponse]:
    """Return extracted OpenThai 2.1 Markdown per page for preview."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")
    result = await session.execute(
        select(DocumentPage)
        .where(DocumentPage.document_id == document_id)
        .order_by(DocumentPage.page_number)
    )
    return [
        DocumentPageResponse(
            page_number=p.page_number,
            markdown_content=p.markdown_content,
            char_count=p.char_count,
            has_tables=p.has_tables,
            has_math=p.has_math,
            ocr_duration_ms=p.ocr_duration_ms,
        )
        for p in result.scalars().all()
    ]


@router.get("/documents/{document_id}/download")
async def download_document(
    document_id: UUID,
    session: AsyncSession = Depends(get_db),
    storage: LocalStorageService = Depends(get_storage),
) -> FileResponse:
    """Download original PDF file from Local Disk."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")
    pdf_path = storage.get_pdf_path(doc.collection_id, doc.id)
    if not pdf_path.exists():
        raise NotFoundError("PDF file missing on Local Disk.")
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=doc.filename,
    )


@router.post(
    "/documents/{document_id}/reindex",
    response_model=DocumentUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def reindex_document(
    document_id: UUID,
    session: AsyncSession = Depends(get_db),
    arq_pool: ArqRedis = Depends(get_arq_pool),
    progress_store: JobProgressStore = Depends(get_progress_store),
) -> DocumentUploadResponse:
    """Enqueue zero-OCR re-chunking & re-embedding from saved DocumentPages."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")

    job_id = f"reindex-{doc.id}-{uuid4().hex[:8]}"
    doc.status = "queued"
    doc.error_message = None
    doc.arq_job_id = job_id
    await session.commit()

    await progress_store.set_job_progress(
        job_id,
        {
            "status": "queued",
            "stage": "queued",
            "current_page": 0,
            "total_pages": doc.page_count,
            "percent": 0,
            "message": "Queued for re-indexing",
            "error_message": None,
        },
    )
    try:
        await arq_pool.enqueue_job("reindex_document_job", str(doc.id), _job_id=job_id)
    except Exception as exc:
        doc.status = "failed"
        doc.error_message = str(exc)
        await session.commit()
        await progress_store.set_job_progress(
            job_id,
            {
                "status": "failed",
                "stage": "failed",
                "current_page": 0,
                "total_pages": doc.page_count,
                "percent": 0,
                "message": "Failed to enqueue re-index job",
                "error_message": str(exc),
            },
        )
        raise

    return DocumentUploadResponse(
        document_id=doc.id,
        job_id=job_id,
        status=doc.status,
        filename=doc.filename,
    )


@router.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: UUID,
    session: AsyncSession = Depends(get_db),
    storage: LocalStorageService = Depends(get_storage),
) -> None:
    """Delete document, its PostgreSQL chunks/pages, and Local Disk files."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")
    collection_id = doc.collection_id

    await session.delete(doc)
    await session.commit()
    storage.delete_document_dir(collection_id, document_id)
