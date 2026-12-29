"""Tests for IngestionService ingest/rollback/reindex and safe bounded PDF upload."""

import io
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from PIL import Image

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


class _EventRecordingSession(_FakeIngestionSession):
    def __init__(
        self,
        doc: Document,
        collection: Collection,
        pages: list[DocumentPage],
        events: list[str],
    ) -> None:
        super().__init__(doc, collection, pages)
        self.events = events

    async def execute(self, stmt: object) -> SimpleNamespace:
        sql_str = str(stmt)
        if sql_str.lstrip().upper().startswith("DELETE"):
            self.events.append(f"delete:{sql_str.splitlines()[0]}")
        return await super().execute(stmt)


class _FakeOCR:
    def __init__(self, *, fail: bool = False) -> None:
        self.calls = 0
        self.fail = fail

    async def extract_pages(self, pdf_path: Path, on_page_done=None) -> list[OCRPageResult]:
        _ = pdf_path
        self.calls += 1
        if self.fail:
            raise ProviderError("ocr server down")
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
    def __init__(self, *, fail: bool = False, events: list[str] | None = None) -> None:
        self.fail = fail
        self.events = events

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        if self.events is not None:
            self.events.append("embed_texts")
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
    assert out.status == "pending_review"
    assert out.page_count == 1
    assert out.chunk_count == 0
    assert ocr.calls == 1
    saved_progress = await progress.get_job_progress("job-1")
    assert saved_progress is not None
    assert saved_progress["status"] == "pending_review"
    assert saved_progress["percent"] == 100

    failing_ocr = _FakeOCR(fail=True)
    failing_service = IngestionService(storage, progress, failing_ocr, _FakeEmbed())
    failing_session = _FakeIngestionSession(doc, col)
    with pytest.raises(ProviderError):
        await failing_service.ingest_document(
            failing_session,  # type: ignore[arg-type]
            doc.id,
            job_id="job-fail",
        )
    assert failing_session.rolled_back is True
    assert doc.status == "failed"
    assert "ocr server down" in (doc.error_message or "")


async def test_reindex_skips_ocr_and_swaps_after_embedding(tmp_path: Path) -> None:
    col = Collection(id=uuid4(), tenant_id="default", slug="hr", name="HR", settings_json={})
    doc = Document(
        id=uuid4(),
        collection_id=col.id,
        filename="policy.pdf",
        sha256_hash="abc",
        file_size_bytes=10,
        storage_path="",
        status="pending_review",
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

    # Initial index from pending_review -> ready
    init_service = IngestionService(storage, progress, ocr, _FakeEmbed())
    init_session = _FakeIngestionSession(doc, col, pages=[saved_page])
    out = await init_service.reindex_document(init_session, doc.id, job_id="job-init")  # type: ignore[arg-type]
    assert out.status == "ready"
    assert out.chunk_count >= 1
    assert ocr.calls == 0

    # Zero-downtime live re-index computes embeddings BEFORE deleting old chunks
    doc.status = "reindexing"
    events: list[str] = []
    live_service = IngestionService(storage, progress, ocr, _FakeEmbed(events=events))
    live_session = _EventRecordingSession(doc, col, pages=[saved_page], events=events)
    out_live = await live_service.reindex_document(live_session, doc.id, job_id="job-live")  # type: ignore[arg-type]
    assert out_live.status == "ready"
    assert events[0] == "embed_texts"
    assert any(ev.startswith("delete:") for ev in events[1:])

    # If embedding fails during live re-index, no DELETE runs and status becomes failed
    doc.status = "reindexing"
    fail_events: list[str] = []
    fail_service = IngestionService(
        storage, progress, ocr, _FakeEmbed(fail=True, events=fail_events)
    )
    fail_session = _EventRecordingSession(doc, col, pages=[saved_page], events=fail_events)
    with pytest.raises(ProviderError):
        await fail_service.reindex_document(fail_session, doc.id, job_id="job-live-fail")  # type: ignore[arg-type]
    assert fail_events == ["embed_texts"]
    assert fail_session.rolled_back is True
    assert doc.status == "failed"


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


async def test_document_pages_update_progress_reindex_and_pdf_image(tmp_path: Path) -> None:
    col = Collection(id=uuid4(), tenant_id="default", slug="hr", name="HR", settings_json={})
    doc = Document(
        id=uuid4(),
        collection_id=col.id,
        filename="manual.pdf",
        sha256_hash="abc",
        file_size_bytes=100,
        storage_path="",
        status="ready",
        page_count=2,
        chunk_count=4,
    )
    page1 = DocumentPage(
        id=uuid4(),
        document_id=doc.id,
        page_number=1,
        markdown_content="หน้าหนึ่งเดิม",
        char_count=12,
        has_tables=False,
        has_math=False,
        ocr_duration_ms=10,
    )
    page2 = DocumentPage(
        id=uuid4(),
        document_id=doc.id,
        page_number=2,
        markdown_content="หน้าสองเดิม",
        char_count=11,
        has_tables=False,
        has_math=False,
        ocr_duration_ms=12,
    )
    storage = LocalStorageService(tmp_path)
    pdf_buf = io.BytesIO()
    Image.new("RGB", (200, 260), color=(255, 255, 255)).save(pdf_buf, format="PDF")
    storage.save_pdf_bytes(col.id, doc.id, pdf_buf.getvalue())

    redis = FakeRedis()
    progress = JobProgressStore(redis)  # type: ignore[arg-type]
    enqueued: list[tuple[str, str]] = []

    class _MockArq:
        async def enqueue_job(
            self,
            name: str,
            doc_id_str: str,
            **kwargs: object,
        ) -> SimpleNamespace:
            enqueued.append((name, doc_id_str))
            return SimpleNamespace(job_id=str(kwargs.get("_job_id", "job")))

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(documents.router, prefix="/api/v1")

    db_session = _FakeIngestionSession(doc, col, pages=[page1, page2])

    async def override_db() -> AsyncIterator[_FakeIngestionSession]:
        yield db_session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_storage] = lambda: storage
    app.dependency_overrides[get_progress_store] = lambda: progress
    app.dependency_overrides[get_arq_pool] = lambda: _MockArq()
    app.dependency_overrides[get_app_settings] = lambda: Settings()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Multi-page edit on ready doc triggers zero-downtime reindexing + disk sync
        res_edit = await client.put(
            f"/api/v1/documents/{doc.id}/pages",
            json={
                "pages": [
                    {
                        "page_number": 1,
                        "markdown_content": (
                            "```md\r\nน\u0e4d\u0e32เข้า\r\n```\n"
                            "<table><tr><td>A</td></tr></table>"
                        ),
                    },
                    {
                        "page_number": 2,
                        "markdown_content": "สูตร $$E=mc^2$$",
                    },
                ]
            },
        )
        assert res_edit.status_code == 202
        assert res_edit.json()["status"] == "reindexing"
        assert doc.status == "reindexing"
        assert "```md\nนำเข้า\n```" in page1.markdown_content
        assert page1.has_tables is True
        assert page1.has_math is False
        assert page2.has_tables is False
        assert page2.has_math is True
        assert page1.char_count == len(page1.markdown_content)
        assert enqueued[-1] == ("reindex_document_job", str(doc.id))
        doc_dir = tmp_path / str(col.id) / str(doc.id)
        p1_disk = (doc_dir / "pages" / "page_0001.md").read_text(encoding="utf-8")
        p2_disk = (doc_dir / "pages" / "page_0002.md").read_text(encoding="utf-8")
        assert p1_disk == page1.markdown_content
        assert p2_disk == page2.markdown_content
        assert "สูตร $$E=mc^2$$" in (doc_dir / "full.md").read_text(encoding="utf-8")

        # Editing or manual reindex while reindexing returns 409
        res_conflict = await client.put(
            f"/api/v1/documents/{doc.id}/pages",
            json={"pages": [{"page_number": 1, "markdown_content": "blocked"}]},
        )
        assert res_conflict.status_code == 409
        assert (await client.post(f"/api/v1/documents/{doc.id}/reindex")).status_code == 409

        # pending_review blocks shortcut reindex (409), reports 100% progress, allows empty approve
        doc.status = "pending_review"
        doc.chunk_count = 0
        res_prog = await client.get(f"/api/v1/documents/{doc.id}/progress")
        assert res_prog.status_code == 200
        assert res_prog.json()["status"] == "pending_review"
        assert res_prog.json()["percent"] == 100
        assert (await client.post(f"/api/v1/documents/{doc.id}/reindex")).status_code == 409

        # Validation failures (422)
        res_dup = await client.put(
            f"/api/v1/documents/{doc.id}/pages",
            json={
                "pages": [
                    {"page_number": 1, "markdown_content": "a"},
                    {"page_number": 1, "markdown_content": "b"},
                ]
            },
        )
        assert res_dup.status_code == 422

        res_missing = await client.put(
            f"/api/v1/documents/{doc.id}/pages",
            json={"pages": [{"page_number": 99, "markdown_content": "x"}]},
        )
        assert res_missing.status_code == 422

        res_blank = await client.put(
            f"/api/v1/documents/{doc.id}/pages",
            json={
                "pages": [
                    {"page_number": 1, "markdown_content": "   "},
                    {"page_number": 2, "markdown_content": "\n"},
                ]
            },
        )
        assert res_blank.status_code == 422

        # Approve pending_review without editing any page (pages: [])
        page1.markdown_content = "มีเนื้อหาพร้อมนำเข้า"
        res_approve = await client.put(
            f"/api/v1/documents/{doc.id}/pages",
            json={"pages": []},
        )
        assert res_approve.status_code == 202
        assert res_approve.json()["status"] == "queued"

        # On-demand PDF page rendering
        res_img = await client.get(f"/api/v1/documents/{doc.id}/pages/1/image")
        assert res_img.status_code == 200
        assert res_img.headers["content-type"] == "image/jpeg"
        assert res_img.content[:2] == b"\xff\xd8"

        res_img_oob = await client.get(f"/api/v1/documents/{doc.id}/pages/2/image")
        assert res_img_oob.status_code == 404
