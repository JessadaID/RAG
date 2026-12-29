"""Tests for IngestionService ingest/rollback/reindex and safe bounded PDF upload."""

from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.deps import (
    get_app_settings,
    get_arq_pool,
    get_db,
    get_progress_store,
    get_storage,
)
from app.api.v1 import documents
from app.core.config import MAX_UPLOAD_SIZE_BYTES, Settings
from app.core.exceptions import ProviderError, register_exception_handlers
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.models import Collection, Document, DocumentPage
from app.providers.base import OCRPageResult
from app.services.ingestion import IngestionService
from tests.conftest import FakeRedis


class _FakeIngestionSession:
    def __init__(
        self,
        doc: Document,
        collection: Collection,
        pages: list[DocumentPage] | None = None,
    ) -> None:
        self.doc = doc
        self.collection = collection
        self.pages = pages or []
        self.added: list[object] = []
        self.rolled_back = False
        self.commits = 0

    async def get(self, model: object, ident: UUID) -> object | None:
        if model is Document and ident == self.doc.id:
            return self.doc
        if model is Collection and ident == self.collection.id:
            return self.collection
        return None

    def add(self, obj: object) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = uuid4()  # type: ignore[attr-defined]
        self.added.append(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        self.rolled_back = True

    async def execute(self, stmt: object) -> SimpleNamespace:
        _ = stmt
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: list(self.pages)))


class _FakeOCR:
    def __init__(self) -> None:
        self.calls = 0

    async def extract_pages(self, pdf_path: Path, on_page_done=None) -> list[OCRPageResult]:
        _ = pdf_path
        self.calls += 1
        page = OCRPageResult(
            page_number=1,
            markdown_content="# นโยบาย\n\nลาป่วยได้ 30 วันต่อปี",
            char_count=30,
            has_tables=False,
            has_math=False,
            duration_ms=12,
        )
        if on_page_done is not None:
            await on_page_done(1, 1, page)
        return [page]

    async def health_check(self) -> dict[str, str]:
        return {"status": "healthy"}


class _FakeEmbed:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        if self.fail:
            raise ProviderError("embedding down")
        return [[0.1] * 1024 for _ in texts]

    async def embed_query(self, query: str) -> list[float]:
        _ = query
        return [0.1] * 1024

    async def health_check(self) -> dict[str, str]:
        return {"status": "healthy"}


async def test_ingestion_success_and_failure_rollback(tmp_path: Path) -> None:
    col = Collection(id=uuid4(), tenant_id="default", slug="hr", name="HR", settings_json={})
    doc = Document(
        id=uuid4(),
        collection_id=col.id,
        filename="policy.pdf",
        sha256_hash="abc",
        file_size_bytes=10,
        storage_path="",
        status="queued",
    )
    storage = LocalStorageService(tmp_path)
    storage.save_pdf_bytes(col.id, doc.id, b"%PDF-1.4\nfake")
    redis = FakeRedis()
    progress = JobProgressStore(redis)  # type: ignore[arg-type]

    ocr = _FakeOCR()
    service = IngestionService(storage, progress, ocr, _FakeEmbed())
    session = _FakeIngestionSession(doc, col)

    out = await service.ingest_document(session, doc.id, job_id="job-1")  # type: ignore[arg-type]
    assert out.status == "ready"
    assert out.page_count == 1
    assert out.chunk_count >= 1
    assert ocr.calls == 1
    saved_progress = await progress.get_job_progress("job-1")
    assert saved_progress is not None and saved_progress["percent"] == 100

    failing_service = IngestionService(storage, progress, ocr, _FakeEmbed(fail=True))
    failing_session = _FakeIngestionSession(doc, col)
    with pytest.raises(ProviderError):
        await failing_service.ingest_document(
            failing_session,  # type: ignore[arg-type]
            doc.id,
            job_id="job-fail",
        )
    assert failing_session.rolled_back is True
    assert doc.status == "failed"
    assert "embedding down" in (doc.error_message or "")


async def test_reindex_skips_ocr(tmp_path: Path) -> None:
    col = Collection(id=uuid4(), tenant_id="default", slug="hr", name="HR", settings_json={})
    doc = Document(
        id=uuid4(),
        collection_id=col.id,
        filename="policy.pdf",
        sha256_hash="abc",
        file_size_bytes=10,
        storage_path="",
        status="ready",
    )
    saved_page = DocumentPage(
        id=uuid4(),
        document_id=doc.id,
        page_number=1,
        markdown_content="# หัวข้อ\n\nเนื้อหาเดิมสำหรับ reindex",
        char_count=35,
    )
    storage = LocalStorageService(tmp_path)
    progress = JobProgressStore(FakeRedis())  # type: ignore[arg-type]
    ocr = _FakeOCR()
    service = IngestionService(storage, progress, ocr, _FakeEmbed())
    session = _FakeIngestionSession(doc, col, pages=[saved_page])

    out = await service.reindex_document(session, doc.id, job_id="job-re")  # type: ignore[arg-type]
    assert out.status == "ready"
    assert out.chunk_count >= 1
    assert ocr.calls == 0


async def test_upload_rejects_oversized_and_preserves_existing_on_commit_error(
    tmp_path: Path,
) -> None:
    col = Collection(id=uuid4(), tenant_id="default", slug="hr", name="HR", settings_json={})
    old_doc = Document(
        id=uuid4(),
        collection_id=col.id,
        filename="same.pdf",
        sha256_hash="old",
        file_size_bytes=12,
        storage_path="",
        status="ready",
    )
    storage = LocalStorageService(tmp_path)
    old_pdf, _, _ = storage.save_pdf_bytes(col.id, old_doc.id, b"%PDF-1.4 old")
    redis = FakeRedis()
    progress = JobProgressStore(redis)  # type: ignore[arg-type]

    class _FailingCommitDB:
        async def get(self, model: object, ident: UUID) -> object | None:
            return col if model is Collection and ident == col.id else None

        async def scalar(self, stmt: object) -> object | None:
            _ = stmt
            return old_doc

        async def delete(self, obj: object) -> None:
            _ = obj

        async def flush(self) -> None:
            return None

        def add(self, obj: object) -> None:
            _ = obj

        async def commit(self) -> None:
            raise RuntimeError("db commit failed")

        async def rollback(self) -> None:
            return None

    class _MockArq:
        async def enqueue_job(self, *args: object, **kwargs: object) -> SimpleNamespace:
            _ = (args, kwargs)
            return SimpleNamespace(job_id="unused")

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(documents.router, prefix="/api/v1")

    async def override_db() -> AsyncIterator[_FailingCommitDB]:
        yield _FailingCommitDB()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_storage] = lambda: storage
    app.dependency_overrides[get_progress_store] = lambda: progress
    app.dependency_overrides[get_arq_pool] = lambda: _MockArq()
    app.dependency_overrides[get_app_settings] = lambda: Settings()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Chunked read aborts oversized upload with 422
        oversized = b"%PDF" + (b"0" * (MAX_UPLOAD_SIZE_BYTES + 10))
        res_big = await client.post(
            f"/api/v1/collections/{col.id}/documents/upload",
            files={"file": ("big.pdf", oversized, "application/pdf")},
        )
        assert res_big.status_code == 422
        assert "50 mb" in res_big.json()["detail"].lower()

    # Commit failure during auto-replace leaves the old PDF intact on disk
    with pytest.raises(RuntimeError, match="db commit failed"):
        async with AsyncClient(
            transport=ASGITransport(app=app, raise_app_exceptions=True),
            base_url="http://test",
        ) as client:
            await client.post(
                f"/api/v1/collections/{col.id}/documents/upload",
                files={"file": ("same.pdf", b"%PDF-1.4 new", "application/pdf")},
            )
    assert old_pdf.exists()
