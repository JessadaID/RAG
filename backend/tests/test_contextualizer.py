"""Tests for Anthropic Contextual Retrieval providers and IngestionService enrichment."""

import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from app.core.config import MAX_CONTEXTUAL_SUMMARY_CHARS, Settings
from app.core.exceptions import ProviderError
from app.models import ChildChunk, Collection, Document
from app.providers.base import ContextualizeResult
from app.providers.contextualizer import (
    DisabledContextualizer,
    OllamaContextualizer,
    OpenAICompatibleContextualizer,
    build_document_overview,
    create_contextualizer,
    sanitize_context_summary,
)
from app.services.chunking import ChildChunkDraft, ParentChunkDraft
from app.services.ingestion import IngestionService


def test_sanitize_context_summary_and_document_overview() -> None:
    assert (
        sanitize_context_summary("<think>hmm</think> บริบท: \"กล่าวถึงสิทธิการลาป่วยของพนักงานประจำ\"")
        == "กล่าวถึงสิทธิการลาป่วยของพนักงานประจำ"
    )
    assert sanitize_context_summary("```text\nContext: Leave policy limits.\n```") == (
        "Leave policy limits."
    )
    assert sanitize_context_summary("<think>unclosed") == ""
    assert len(sanitize_context_summary("ก" * (MAX_CONTEXTUAL_SUMMARY_CHARS + 50))) == (
        MAX_CONTEXTUAL_SUMMARY_CHARS
    )

    parents = [
        ParentChunkDraft(
            parent_index=0,
            page_start=1,
            page_end=1,
            heading_path="หมวด 1 > การลาป่วย",
            content="เนื้อหา",
            char_count=7,
            children=[],
        )
    ]
    overview = build_document_overview(
        "hr-policy.pdf",
        [(1, "คู่มือพนักงานประจำปี 2569 ว่าด้วยสิทธิประโยชน์และระเบียบการลา")],
        parents,
        max_chars=300,
    )
    assert "hr-policy.pdf" in overview
    assert "หมวด 1 > การลาป่วย" in overview
    assert "คู่มือพนักงานประจำปี 2569" in overview
    assert len(overview) <= 300


async def test_disabled_contextualizer() -> None:
    ctx = DisabledContextualizer()
    res = await ctx.generate_chunk_context(
        document_overview="doc",
        parent_content="parent",
        chunk_content="chunk",
        filename="a.pdf",
        page_number=1,
        heading_path="h1",
    )
    assert res.was_contextualized is False
    assert res.context_prefix == ""
    assert (await ctx.health_check())["status"] == "disabled"


async def test_openai_compatible_contextualizer_retry_fail_open_and_health() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "ctx-model"}]})
        payload = json.loads(request.content.decode("utf-8"))
        content_text = str(payload["messages"])
        if "retry_case" in content_text:
            attempts += 1
            if attempts == 1:
                return httpx.Response(
                    429,
                    headers={"Retry-After": "0"},
                    json={"error": {"message": "Limit 8000, Used 3000, Requested 4000."}},
                )
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": "สรุปเงื่อนไขการลาป่วยสำหรับพนักงานประจำ"}}
                    ]
                },
            )
        if "timeout_case" in content_text:
            raise httpx.ReadTimeout("timeout", request=request)
        return httpx.Response(500, text="boom")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        settings = Settings(
            contextualizer_provider="openai_compatible",
            contextualizer_api_base_url="http://localhost:9001/v1",
            contextualizer_api_key="",
            contextualizer_model="openai/gpt-oss-20b",
            contextualizer_reasoning_effort="low",
            contextualizer_rate_limit_max_retries=2,
            contextualizer_fail_open=True,
        )
        ctx = OpenAICompatibleContextualizer(client, settings)
        res_ok = await ctx.generate_chunk_context(
            document_overview="overview",
            parent_content="parent",
            chunk_content="retry_case chunk",
            filename="hr.pdf",
            page_number=2,
            heading_path="การลา",
        )
        assert attempts == 2
        assert res_ok.was_contextualized is True
        assert res_ok.context_prefix == "สรุปเงื่อนไขการลาป่วยสำหรับพนักงานประจำ"

        res_to = await ctx.generate_chunk_context(
            document_overview="overview",
            parent_content="parent",
            chunk_content="timeout_case chunk",
            filename="hr.pdf",
            page_number=2,
            heading_path="การลา",
        )
        assert res_to.was_contextualized is False
        assert res_to.fallback_used is True

        health = await ctx.health_check()
        assert health["status"] == "healthy"
        assert health["base_url"] == "http://localhost:9001/v1"

        closed = OpenAICompatibleContextualizer(
            client,
            Settings(
                contextualizer_provider="openai_compatible",
                contextualizer_api_base_url="http://localhost:9001/v1",
                contextualizer_model="ctx-model",
                contextualizer_fail_open=False,
            ),
        )
        with pytest.raises(ProviderError):
            await closed.generate_chunk_context(
                document_overview="overview",
                parent_content="parent",
                chunk_content="error chunk",
                filename="hr.pdf",
                page_number=1,
                heading_path="",
            )


async def test_ollama_contextualizer_and_factory() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{"name": "qwen3:1.7b"}]})
        return httpx.Response(
            200,
            json={"message": {"content": "ตารางอัตราเบี้ยเลี้ยงการเดินทางภายในประเทศ"}},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        ctx = create_contextualizer(
            client,
            Settings(
                contextualizer_provider="ollama",
                contextualizer_model="qwen3:1.7b",
            ),
        )
        assert isinstance(ctx, OllamaContextualizer)
        res = await ctx.generate_chunk_context(
            document_overview="doc",
            parent_content="parent",
            chunk_content="500 บาทต่อวัน",
            filename="travel.pdf",
            page_number=3,
            heading_path="ค่าเบี้ยเลี้ยง",
        )
        assert res.was_contextualized is True
        assert res.context_prefix == "ตารางอัตราเบี้ยเลี้ยงการเดินทางภายในประเทศ"
        assert (await ctx.health_check())["status"] == "healthy"


async def test_ingestion_persist_chunks_enriches_contextual_content_and_fts_tokens(
    monkeypatch,
) -> None:
    class _FakeProgress:
        def __init__(self) -> None:
            self.stages: list[str] = []

        async def set_job_progress(self, job_id: str, progress: dict[str, object]) -> None:
            _ = job_id
            self.stages.append(str(progress.get("stage", "")))

    class _FakeEmbedding:
        def __init__(self) -> None:
            self.received_texts: list[str] = []

        async def embed_texts(self, texts: list[str]) -> list[list[float]]:
            self.received_texts.extend(texts)
            return [[0.1] * 4 for _ in texts]

    class _FakeContextualizer:
        async def generate_chunk_context(self, **kwargs: object) -> ContextualizeResult:
            _ = kwargs
            return ContextualizeResult(
                context_prefix="ข้อบังคับฝ่ายบุคคลเรื่องวันลาป่วยพนักงาน",
                was_contextualized=True,
                latency_ms=10,
            )

        async def health_check(self) -> dict[str, str]:
            return {"status": "healthy"}

    class _FakeSession:
        def __init__(self) -> None:
            self.added: list[object] = []

        async def execute(self, stmt: object) -> SimpleNamespace:
            _ = stmt
            return SimpleNamespace()

        def add(self, obj: object) -> None:
            self.added.append(obj)

        async def flush(self) -> None:
            for item in self.added:
                if getattr(item, "id", None) is None:
                    item.id = uuid4()  # type: ignore[attr-defined]

    child_draft = ChildChunkDraft(
        chunk_index=0,
        page_number=1,
        heading_path="การลา",
        content="ลาป่วยได้ไม่เกิน 30 วันต่อปี",
        contextual_content="[เอกสาร: hr.pdf | หน้า 1 | หัวข้อ: การลา]\nลาป่วยได้ไม่เกิน 30 วันต่อปี",
        search_tokens="ลาป่วย",
        has_tables=False,
        has_math=False,
    )
    parent_draft = ParentChunkDraft(
        parent_index=0,
        page_start=1,
        page_end=1,
        heading_path="การลา",
        content="ลาป่วยได้ไม่เกิน 30 วันต่อปี",
        char_count=26,
        children=[child_draft],
    )

    from app.services import chunking

    monkeypatch.setattr(
        chunking.StructureAwareChunker,
        "chunk_pages",
        lambda self, filename, pages: [parent_draft],
    )

    progress = _FakeProgress()
    embedding = _FakeEmbedding()
    service = IngestionService(
        storage=None,  # type: ignore[arg-type]
        progress_store=progress,  # type: ignore[arg-type]
        ocr_provider=None,  # type: ignore[arg-type]
        embedding_provider=embedding,  # type: ignore[arg-type]
        contextualizer=_FakeContextualizer(),
        contextualizer_concurrency=2,
    )
    doc = Document(
        id=uuid4(),
        collection_id=uuid4(),
        filename="hr.pdf",
        sha256_hash="0" * 64,
        storage_path="/tmp/hr.pdf",
    )
    col = Collection(id=doc.collection_id, tenant_id="default", slug="hr", name="HR")
    session = _FakeSession()

    count = await service._persist_chunks(
        session,  # type: ignore[arg-type]
        doc,
        col,
        [(1, "ลาป่วยได้ไม่เกิน 30 วันต่อปี")],
        job_id="job-1",
    )

    assert count == 1
    assert "contextualizing" in progress.stages
    assert "[บริบท: ข้อบังคับฝ่ายบุคคลเรื่องวันลาป่วยพนักงาน]" in embedding.received_texts[0]

    child_rows = [item for item in session.added if isinstance(item, ChildChunk)]
    assert len(child_rows) == 1
    assert child_rows[0].metadata_json["contextualized"] is True
    assert child_rows[0].metadata_json["context_summary"] == "ข้อบังคับฝ่ายบุคคลเรื่องวันลาป่วยพนักงาน"
    assert "ฝ่าย" in child_rows[0].search_tokens
    assert "บุคคล" in child_rows[0].search_tokens
    assert "ลาป่วย" in child_rows[0].search_tokens
