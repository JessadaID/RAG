"""Document upload, ARQ progress, OCR review/editing, reindex, download, and delete APIs."""

import asyncio
from pathlib import Path
from uuid import UUID, uuid4

from arq.connections import ArqRedis
from arq.jobs import Job, JobStatus
from fastapi import APIRouter, Depends, File, UploadFile, status
from fastapi.responses import FileResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_app_settings,
    get_arq_pool,
    get_db,
    get_progress_store,
    get_storage,
    require_permission,
)
from app.core.config import MAX_UPLOAD_SIZE_BYTES, Settings
from app.core.exceptions import ConflictError, NotFoundError, ValidationError
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.models import Collection, Document, DocumentPage
from app.providers.ocr import detect_markdown_features, render_pdf_page_to_jpeg_bytes
from app.schemas.document import (
    DocumentPageResponse,
    DocumentPagesUpdateRequest,
    DocumentProgressResponse,
    DocumentResponse,
    DocumentUploadResponse,
)

router = APIRouter(tags=["Documents"])

UPLOAD_READ_CHUNK_BYTES = 1024 * 1024
ACTIVE_DOCUMENT_STATUSES = frozenset({"queued", "processing", "reindexing"})


def _normalize_edited_markdown(text: str) -> str:
    """Normalize line endings and Thai Sara Am without stripping user code fences."""
    return text.replace("\r\n", "\n").replace("\u0e4d\u0e32", "\u0e33")


async def _enqueue_reindex(
    session: AsyncSession,
    doc: Document,
    arq_pool: ArqRedis,
    progress_store: JobProgressStore,
) -> DocumentUploadResponse:
    """Persist status/job metadata and enqueue zero-OCR indexing or live re-indexing."""
    is_live_reindex = doc.status == "ready" and doc.chunk_count > 0
    next_status = "reindexing" if is_live_reindex else "queued"
    job_id = f"reindex-{doc.id}-{uuid4().hex[:8]}"
    doc.status = next_status
    doc.error_message = None
    doc.arq_job_id = job_id
    await session.commit()

    await progress_store.set_job_progress(
        job_id,
        {
            "status": next_status,
            "stage": "queued",
            "current_page": 0,
            "total_pages": doc.page_count,
            "percent": 0,
            "message": "Queued for re-indexing" if is_live_reindex else "Queued for indexing",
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


@router.get(
    "/collections/{collection_id}/documents",
    response_model=list[DocumentResponse],
    dependencies=[Depends(require_permission("kb:manage"))],
)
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
    dependencies=[Depends(require_permission("kb:manage"))],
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


@router.get(
    "/documents/{document_id}/progress",
    response_model=DocumentProgressResponse,
    dependencies=[Depends(require_permission("kb:manage"))],
)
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
    if doc.status == "pending_review":
        return DocumentProgressResponse(
            document_id=doc.id,
            status="pending_review",
            stage="pending_review",
            current_page=doc.page_count,
            total_pages=doc.page_count,
            percent=100,
            message=f"OCR เสร็จสิ้น ({doc.page_count} หน้า) — รอตรวจสอบก่อนนำเข้า RAG",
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


@router.get(
    "/documents/{document_id}/pages",
    response_model=list[DocumentPageResponse],
    dependencies=[Depends(require_permission("kb:manage"))],
)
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


@router.put(
    "/documents/{document_id}/pages",
    response_model=DocumentUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(require_permission("kb:manage"))],
)
async def update_document_pages(
    document_id: UUID,
    payload: DocumentPagesUpdateRequest,
    session: AsyncSession = Depends(get_db),
    storage: LocalStorageService = Depends(get_storage),
    arq_pool: ArqRedis = Depends(get_arq_pool),
    progress_store: JobProgressStore = Depends(get_progress_store),
) -> DocumentUploadResponse:
    """Overwrite edited Markdown pages directly and enqueue indexing/zero-downtime re-indexing."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")
    if doc.status in ACTIVE_DOCUMENT_STATUSES:
        raise ConflictError("Document is currently queued or processing.")

    result = await session.execute(
        select(DocumentPage)
        .where(DocumentPage.document_id == document_id)
        .order_by(DocumentPage.page_number)
    )
    page_rows = list(result.scalars().all())
    if not page_rows:
        raise ValidationError("Document has no extracted pages to edit.")

    pages_by_num = {p.page_number: p for p in page_rows}
    seen_pages: set[int] = set()
    updated_pages: list[tuple[int, str]] = []

    for item in payload.pages:
        if item.page_number in seen_pages:
            raise ValidationError(f"Duplicate page number {item.page_number} in request.")
        seen_pages.add(item.page_number)
        page_row = pages_by_num.get(item.page_number)
        if page_row is None:
            raise ValidationError(f"Page {item.page_number} does not exist in this document.")

        normalized = _normalize_edited_markdown(item.markdown_content)
        has_tables, has_math = detect_markdown_features(normalized)
        page_row.markdown_content = normalized
        page_row.char_count = len(normalized)
        page_row.has_tables = has_tables
        page_row.has_math = has_math
        updated_pages.append((item.page_number, normalized))

    if not any(p.markdown_content.strip() for p in page_rows):
        raise ValidationError("Document must contain non-empty text on at least one page.")

    response = await _enqueue_reindex(session, doc, arq_pool, progress_store)

    if updated_pages:
        for page_num, content in updated_pages:
            storage.save_page_markdown(doc.collection_id, doc.id, page_num, content)
        storage.save_full_markdown(
            doc.collection_id,
            doc.id,
            [(p.page_number, p.markdown_content) for p in page_rows],
        )

    return response


@router.get(
    "/documents/{document_id}/pages/{page_number}/image",
    dependencies=[Depends(require_permission("chat:use", "kb:manage"))],
)
async def get_document_page_image(
    document_id: UUID,
    page_number: int,
    session: AsyncSession = Depends(get_db),
    storage: LocalStorageService = Depends(get_storage),
) -> Response:
    """Render a single PDF page to JPEG on demand without saving extra image files to disk."""
    if page_number < 1:
        raise ValidationError("Page number must be >= 1.")
    doc = await session.get(Document, document_id)
    if doc is None:
        raise NotFoundError(f"Document {document_id} not found.")
    pdf_path = storage.get_pdf_path(doc.collection_id, doc.id)
    if not pdf_path.exists():
        raise NotFoundError("PDF file missing on Local Disk.")
    try:
        image_bytes = await asyncio.to_thread(
            render_pdf_page_to_jpeg_bytes,
            pdf_path,
            page_number - 1,
        )
    except IndexError as exc:
        raise NotFoundError(f"Page {page_number} not found.") from exc
    return Response(
        content=image_bytes,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.get(
    "/documents/{document_id}/download",
    dependencies=[Depends(require_permission("chat:use", "kb:manage"))],
)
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
    dependencies=[Depends(require_permission("kb:manage"))],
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
    if doc.status in ACTIVE_DOCUMENT_STATUSES:
        raise ConflictError("Document is already queued or processing.")
    if doc.status == "pending_review":
        raise ConflictError(
            "Document is pending review; open the editor to review and index."
        )
    return await _enqueue_reindex(session, doc, arq_pool, progress_store)


@router.delete(
    "/documents/{document_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_permission("kb:manage"))],
)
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
