"""Tests for Hybrid RRF retrieval parent deduplication, blending, and reranker toggle."""

import json
import math
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from app.core.config import Settings
from app.providers.base import RerankCandidate, RerankResult
from app.providers.reranker import DisabledReranker, HTTPReranker
from app.services.retrieval import (
    HYBRID_RRF_SQL,
    RetrievalService,
    deduplicate_parent_rows,
    normalize_rrf_score,
)


def test_deduplicate_parent_rows_keeps_highest_scoring_child() -> None:
    p1, p2 = uuid4(), uuid4()
    d1 = uuid4()
    rows = [
        {
            "parent_id": p1,
            "document_id": d1,
            "filename": "doc.pdf",
            "page_number": 2,
            "page_end": 3,
            "parent_heading_path": "บทที่ 1",
            "child_snippet": "snippet low",
            "parent_content": "full parent 1",
            "rrf_score": 0.015,
        },
        {
            "parent_id": p1,
            "document_id": d1,
            "filename": "doc.pdf",
            "page_number": 3,
            "page_end": 3,
            "parent_heading_path": "บทที่ 1",
            "child_snippet": "snippet high",
            "parent_content": "full parent 1",
            "rrf_score": 0.032,
        },
        {
            "parent_id": p2,
            "document_id": d1,
            "filename": "doc.pdf",
            "page_number": 5,
            "page_end": 5,
            "parent_heading_path": "บทที่ 2",
            "child_snippet": "snippet p2",
            "parent_content": "full parent 2",
            "rrf_score": 0.021,
        },
    ]

    parents = deduplicate_parent_rows(rows)
    assert len(parents) == 2
    assert parents[0].parent_id == p1
    assert parents[0].snippet == "snippet high"
    assert parents[0].page_number == 3
    assert parents[1].parent_id == p2


async def test_disabled_reranker_preserves_order() -> None:
    reranker = DisabledReranker()
    candidates = [
        RerankCandidate(id="a", text="alpha", score=0.9),
        RerankCandidate(id="b", text="beta", score=0.5),
    ]
    res = await reranker.rerank("q", candidates, top_n=1)
    assert res == [RerankResult(id="a", score=0.9)]


class _FakeEmbedding:
    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        return [[0.0] * 1024 for _ in texts]

    async def embed_query(self, query: str) -> list[float]:
        _ = query
        return [0.0] * 1024

    async def health_check(self) -> dict[str, str]:
        return {"status": "healthy"}


async def test_retrieval_empty_query_returns_empty() -> None:
    service = RetrievalService(_FakeEmbedding(), DisabledReranker())
    result = await service.search(None, uuid4(), "   ")  # type: ignore[arg-type]
    assert result == []


def test_hybrid_rrf_sql_casts_weights_to_float() -> None:
    sql_text = HYBRID_RRF_SQL.text
    assert "CAST(:dense_weight AS double precision)" in sql_text
    assert "CAST(:lexical_weight AS double precision)" in sql_text
    assert "CAST(:rrf_k + v.rank_vector AS double precision)" in sql_text
    assert "CAST(:rrf_k + t.rank_text AS double precision)" in sql_text
    assert "WHERE d.status IN ('ready', 'reindexing')" in sql_text


class _ContextRecordingEmbedding:
    def __init__(self) -> None:
        self.query_calls: list[str] = []

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0] for _ in texts]

    async def embed_query(self, query: str) -> list[float]:
        self.query_calls.append(query)
        return [1.0, 0.0]

    async def health_check(self) -> dict[str, str]:
        return {"status": "healthy"}


class _RecordingAsyncSession:
    def __init__(self) -> None:
        self.executed_params: list[dict[str, object]] = []

    async def execute(
        self,
        stmt: object,
        params: dict[str, object] | None = None,
    ) -> SimpleNamespace:
        _ = stmt
        if params is not None:
            self.executed_params.append(params)
        return SimpleNamespace(mappings=lambda: SimpleNamespace(all=lambda: []))


async def test_retrieval_search_embeds_rewritten_query_directly() -> None:
    embedding = _ContextRecordingEmbedding()
    service = RetrievalService(embedding, DisabledReranker())
    db_session = _RecordingAsyncSession()

    res = await service.search(
        db_session,  # type: ignore[arg-type]
        uuid4(),
        "เอกสารที่ต้องใช้สำหรับลาป่วย",
    )

    assert res == []
    assert embedding.query_calls == ["เอกสารที่ต้องใช้สำหรับลาป่วย"]
    assert len(db_session.executed_params) == 1
    params = db_session.executed_params[0]
    assert params["raw_query"] == "เอกสารที่ต้องใช้สำหรับลาป่วย"
    vec = json.loads(str(params["query_embedding"]))
    assert math.sqrt(vec[0] ** 2 + vec[1] ** 2) == pytest.approx(1.0, abs=1e-6)


async def test_http_reranker_infinity_format_timeout_and_health() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200, json={"unix": 123})
        if request.url.path == "/rerank":
            if b"timeout_case" in request.content:
                raise httpx.ReadTimeout("timeout", request=request)
            return httpx.Response(
                200,
                json={
                    "results": [
                        {"index": 1, "relevance_score": 0.92},
                        {"index": 0, "relevance_score": 0.41},
                    ]
                },
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        settings = Settings(
            reranker_provider="http",
            reranker_api_url="http://localhost:8002/rerank",
            reranker_model="BAAI/bge-reranker-v2-m3",
            reranker_timeout_seconds=1.5,
        )
        reranker = HTTPReranker(client, settings)
        candidates = [
            RerankCandidate(id="doc1", text="first", score=0.5),
            RerankCandidate(id="doc2", text="second", score=0.4),
        ]

        ranked = await reranker.rerank("ลาป่วย", candidates, top_n=2)
        assert ranked == [
            RerankResult(id="doc2", score=0.92),
            RerankResult(id="doc1", score=0.41),
        ]

        fallback = await reranker.rerank("timeout_case", candidates, top_n=2)
        assert fallback == [
            RerankResult(id="doc1", score=0.5),
            RerankResult(id="doc2", score=0.4),
        ]

        health = await reranker.health_check()
        assert health["status"] == "healthy"
        assert health["model"] == "BAAI/bge-reranker-v2-m3"


def test_normalize_rrf_score_scales_to_unit_interval() -> None:
    assert normalize_rrf_score(
        (0.6 / 61.0) + (0.4 / 61.0),
        dense_weight=0.6,
        lexical_weight=0.4,
    ) == pytest.approx(1.0)
    assert normalize_rrf_score(
        0.6 / 61.0,
        dense_weight=0.6,
        lexical_weight=0.4,
    ) == pytest.approx(0.6)
    assert normalize_rrf_score(
        0.4 / 61.0,
        dense_weight=0.6,
        lexical_weight=0.4,
    ) == pytest.approx(0.4)
    assert normalize_rrf_score(0.01, dense_weight=0.0, lexical_weight=0.0) == 0.0
    assert normalize_rrf_score(-0.1, dense_weight=0.6, lexical_weight=0.4) == 0.0
    assert normalize_rrf_score(0.0, dense_weight=0.6, lexical_weight=0.4) == 0.0
    assert normalize_rrf_score(0.05, dense_weight=0.6, lexical_weight=0.4) == 1.0


class _StaticRowsAsyncSession:
    def __init__(self, rows: list[dict[str, object]]) -> None:
        self._rows = rows

    async def execute(
        self,
        stmt: object,
        params: dict[str, object] | None = None,
    ) -> SimpleNamespace:
        _ = stmt
        if params is None:
            return SimpleNamespace()
        return SimpleNamespace(mappings=lambda: SimpleNamespace(all=lambda: self._rows))


async def test_retrieval_search_normalizes_rrf_scores_without_reranker() -> None:
    p1, p2 = uuid4(), uuid4()
    doc_id = uuid4()
    db_session = _StaticRowsAsyncSession(
        [
            {
                "parent_id": p1,
                "document_id": doc_id,
                "filename": "doc.pdf",
                "page_number": 1,
                "page_end": 1,
                "parent_heading_path": "บทที่ 1",
                "child_snippet": "snippet 1",
                "parent_content": "full parent 1",
                "rrf_score": 1.0 / 61.0,
            },
            {
                "parent_id": p2,
                "document_id": doc_id,
                "filename": "doc.pdf",
                "page_number": 2,
                "page_end": 2,
                "parent_heading_path": "บทที่ 2",
                "child_snippet": "snippet 2",
                "parent_content": "full parent 2",
                "rrf_score": 0.6 / 61.0,
            },
        ]
    )
    service = RetrievalService(_ContextRecordingEmbedding(), DisabledReranker())

    parents = await service.search(
        db_session,  # type: ignore[arg-type]
        uuid4(),
        "ต้องใช้เอกสารอะไรบ้าง?",
        use_reranker=False,
    )

    assert len(parents) == 2
    assert parents[0].score == pytest.approx(1.0)
    assert parents[1].score == pytest.approx(0.6)


class _FakeThresholdReranker:
    def __init__(self, scores: list[float]) -> None:
        self._scores = scores

    async def rerank(
        self,
        query: str,
        candidates: list[RerankCandidate],
        *,
        top_n: int = 5,
    ) -> list[RerankResult]:
        _ = (query, top_n)
        return [
            RerankResult(id=c.id, score=s)
            for c, s in zip(candidates, self._scores, strict=False)
        ]

    async def health_check(self) -> dict[str, str]:
        return {"status": "healthy"}


async def test_retrieval_passes_similarity_thresholds_and_filters_low_rerank_scores() -> None:
    p1, p2 = uuid4(), uuid4()
    doc_id = uuid4()
    rows = [
        {
            "parent_id": p1,
            "document_id": doc_id,
            "filename": "doc.pdf",
            "page_number": 1,
            "page_end": 1,
            "parent_heading_path": "บทที่ 1",
            "child_snippet": "snippet 1",
            "parent_content": "full parent 1",
            "rrf_score": 0.9 / 61.0,
        },
        {
            "parent_id": p2,
            "document_id": doc_id,
            "filename": "doc.pdf",
            "page_number": 2,
            "page_end": 2,
            "parent_heading_path": "บทที่ 2",
            "child_snippet": "snippet 2",
            "parent_content": "full parent 2",
            "rrf_score": 0.6 / 61.0,
        },
    ]

    assert "min_vector_similarity" in HYBRID_RRF_SQL.text
    assert "exact_trgm_threshold" in HYBRID_RRF_SQL.text
    assert ":raw_query <% c.content" in HYBRID_RRF_SQL.text
    text_cte = HYBRID_RRF_SQL.text.split("text_search AS")[1].split("fused AS")[0]
    assert "ORDER BY" in text_cte.split("LIMIT :fetch_limit")[0]

    # Keep only items >= min_reranker_score (0.05)
    service_partial = RetrievalService(
        _ContextRecordingEmbedding(),
        _FakeThresholdReranker([0.82, 0.02]),
        min_vector_similarity=0.55,
        exact_lexical_trgm_threshold=0.80,
        min_reranker_score=0.05,
    )
    partial = await service_partial.search(
        _StaticRowsAsyncSession(rows),  # type: ignore[arg-type]
        uuid4(),
        "การจัดการสารก่อภูมิแพ้ในอาหาร",
        use_reranker=True,
    )
    assert len(partial) == 1
    assert partial[0].parent_id == p1
    assert partial[0].score == pytest.approx(0.82)

    # When all candidates fall below min_reranker_score, return [] (do not fall back)
    service_none = RetrievalService(
        _ContextRecordingEmbedding(),
        _FakeThresholdReranker([0.03, 0.01]),
        min_reranker_score=0.05,
    )
    empty = await service_none.search(
        _StaticRowsAsyncSession(rows),  # type: ignore[arg-type]
        uuid4(),
        "กี่โมงแล้ว",
        use_reranker=True,
    )
    assert empty == []
