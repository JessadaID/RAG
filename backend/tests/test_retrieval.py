"""Tests for Hybrid RRF retrieval parent deduplication and reranker toggle."""

from uuid import uuid4

from app.providers.base import RerankCandidate, RerankResult
from app.providers.reranker import DisabledReranker
from app.services.retrieval import HYBRID_RRF_SQL, RetrievalService, deduplicate_parent_rows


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
