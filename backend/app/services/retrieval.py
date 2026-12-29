"""PostgreSQL pgvector + Thai FTS + pg_trgm Hybrid Search with RRF and Parent expansion."""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import (
    DEFAULT_COLLECTION_TOP_K,
    DEFAULT_EXACT_LEXICAL_TRGM_THRESHOLD,
    DEFAULT_HNSW_EF_SEARCH,
    DEFAULT_MIN_FETCH_LIMIT,
    DEFAULT_MIN_RERANKER_SCORE,
    DEFAULT_MIN_VECTOR_SIMILARITY,
    DEFAULT_OVERSAMPLE_MULTIPLIER,
    DEFAULT_RRF_K,
    DEFAULT_TRGM_SIMILARITY_THRESHOLD,
)
from app.core.tokenizer import build_lexical_websearch_query, extract_search_terms
from app.providers.base import EmbeddingProvider, RerankCandidate, RerankerProvider

HYBRID_RRF_SQL = text(
    """
    WITH vector_search AS (
        SELECT
            c.id,
            ROW_NUMBER() OVER (
                ORDER BY c.embedding <=> CAST(:query_embedding AS vector)
            ) AS rank_vector
        FROM child_chunks c
        WHERE c.collection_id = :collection_id
          AND (
              CAST(:min_vector_similarity AS double precision) <= 0.0
              OR (1.0 - (c.embedding <=> CAST(:query_embedding AS vector)))
                 >= CAST(:min_vector_similarity AS double precision)
          )
        ORDER BY c.embedding <=> CAST(:query_embedding AS vector)
        LIMIT :fetch_limit
    ),
    text_search AS (
        SELECT
            c.id,
            (
                :tokenized_query <> ''
                AND c.tsv @@ websearch_to_tsquery('simple', :tokenized_query)
            ) AS fts_hit,
            word_similarity(:raw_query, c.content) AS trgm_score,
            ROW_NUMBER() OVER (
                ORDER BY
                    ts_rank_cd(c.tsv, websearch_to_tsquery('simple', :tokenized_query)) DESC,
                    word_similarity(:raw_query, c.content) DESC
            ) AS rank_text
        FROM child_chunks c
        WHERE c.collection_id = :collection_id
          AND (
              (:tokenized_query <> '' AND c.tsv @@ websearch_to_tsquery('simple', :tokenized_query))
              OR (:raw_query <% c.content)
          )
        ORDER BY
            ts_rank_cd(c.tsv, websearch_to_tsquery('simple', :tokenized_query)) DESC,
            word_similarity(:raw_query, c.content) DESC
        LIMIT :fetch_limit
    ),
    fused AS (
        SELECT
            COALESCE(v.id, t.id) AS child_id,
            COALESCE(
                CAST(:dense_weight AS double precision)
                / CAST(:rrf_k + v.rank_vector AS double precision),
                0.0
            )
            + COALESCE(
                CAST(:lexical_weight AS double precision)
                / CAST(:rrf_k + t.rank_text AS double precision),
                0.0
            ) AS rrf_score
        FROM vector_search v
        FULL OUTER JOIN text_search t ON v.id = t.id
        WHERE v.id IS NOT NULL
           OR CAST(:min_vector_similarity AS double precision) <= 0.0
           OR (
               COALESCE(t.fts_hit, FALSE)
               AND COALESCE(t.trgm_score, 0.0) >= CAST(:exact_trgm_threshold AS double precision)
           )
    )
    SELECT
        f.child_id,
        f.rrf_score,
        c.parent_id,
        c.document_id,
        c.page_number,
        c.heading_path AS child_heading_path,
        c.content AS child_snippet,
        p.page_start,
        p.page_end,
        p.heading_path AS parent_heading_path,
        p.content AS parent_content,
        d.filename
    FROM fused f
    JOIN child_chunks c ON c.id = f.child_id
    JOIN parent_chunks p ON p.id = c.parent_id
    JOIN documents d ON d.id = c.document_id
    WHERE d.status IN ('ready', 'reindexing')
    ORDER BY f.rrf_score DESC
    LIMIT :candidate_limit;
    """
)


@dataclass(slots=True)
class RetrievedParent:
    """Deduplicated parent chunk with citation metadata and relevance score."""

    parent_id: UUID
    document_id: UUID
    filename: str
    page_number: int
    page_end: int
    heading_path: str
    snippet: str
    parent_content: str
    score: float


def deduplicate_parent_rows(rows: list[dict[str, Any]]) -> list[RetrievedParent]:
    """Group child hits by parent_id keeping the highest-scoring snippet per parent."""
    seen: dict[UUID, RetrievedParent] = {}
    for row in rows:
        parent_id = row["parent_id"]
        if isinstance(parent_id, str):
            parent_id = UUID(parent_id)
        doc_id = row["document_id"]
        if isinstance(doc_id, str):
            doc_id = UUID(doc_id)

        score = float(row["rrf_score"])
        existing = seen.get(parent_id)
        if existing is not None and existing.score >= score:
            continue

        heading = (row.get("parent_heading_path") or row.get("child_heading_path") or "").strip()
        seen[parent_id] = RetrievedParent(
            parent_id=parent_id,
            document_id=doc_id,
            filename=str(row["filename"]),
            page_number=int(row["page_number"]),
            page_end=int(row["page_end"]),
            heading_path=heading,
            snippet=str(row["child_snippet"]),
            parent_content=str(row["parent_content"]),
            score=score,
        )

    return sorted(seen.values(), key=lambda item: item.score, reverse=True)


def normalize_rrf_score(
    raw_score: float,
    *,
    dense_weight: float,
    lexical_weight: float,
    rrf_k: int = DEFAULT_RRF_K,
) -> float:
    """Normalize raw weighted RRF score to [0.0, 1.0] against its theoretical maximum."""
    max_rrf = (dense_weight + lexical_weight) / float(rrf_k + 1)
    if max_rrf <= 0.0 or raw_score <= 0.0:
        return 0.0
    return min(1.0, max(0.0, raw_score / max_rrf))


class RetrievalService:
    """Performs PostgreSQL Hybrid Search (HNSW + FTS + Trigram RRF) with optional reranking."""

    def __init__(
        self,
        embedding_provider: EmbeddingProvider,
        reranker: RerankerProvider,
        *,
        min_vector_similarity: float = DEFAULT_MIN_VECTOR_SIMILARITY,
        exact_lexical_trgm_threshold: float = DEFAULT_EXACT_LEXICAL_TRGM_THRESHOLD,
        min_reranker_score: float = DEFAULT_MIN_RERANKER_SCORE,
    ) -> None:
        self.embedding_provider = embedding_provider
        self.reranker = reranker
        self.min_vector_similarity = min_vector_similarity
        self.exact_lexical_trgm_threshold = exact_lexical_trgm_threshold
        self.min_reranker_score = min_reranker_score

    async def search(
        self,
        session: AsyncSession,
        collection_id: UUID,
        query: str,
        *,
        top_k: int = DEFAULT_COLLECTION_TOP_K,
        dense_weight: float = 0.6,
        lexical_weight: float = 0.4,
        use_reranker: bool = False,
    ) -> list[RetrievedParent]:
        """Run Hybrid Search in PostgreSQL and return top_k deduplicated Parent chunks."""
        cleaned_query = query.strip()
        if not cleaned_query:
            return []

        query_embedding = await self.embedding_provider.embed_query(cleaned_query)
        tokenized_query = build_lexical_websearch_query(extract_search_terms(cleaned_query))
        vector_literal = "[" + ",".join(f"{v:.8f}" for v in query_embedding) + "]"
        fetch_limit = max(top_k * DEFAULT_OVERSAMPLE_MULTIPLIER, DEFAULT_MIN_FETCH_LIMIT)
        candidate_limit = fetch_limit

        await session.execute(text(f"SET LOCAL hnsw.ef_search = {DEFAULT_HNSW_EF_SEARCH};"))
        await session.execute(
            text(
                f"SET LOCAL pg_trgm.word_similarity_threshold = "
                f"{DEFAULT_TRGM_SIMILARITY_THRESHOLD:.4f};"
            )
        )
        result = await session.execute(
            HYBRID_RRF_SQL,
            {
                "collection_id": collection_id,
                "query_embedding": vector_literal,
                "tokenized_query": tokenized_query,
                "raw_query": cleaned_query,
                "min_vector_similarity": self.min_vector_similarity,
                "exact_trgm_threshold": self.exact_lexical_trgm_threshold,
                "dense_weight": dense_weight,
                "lexical_weight": lexical_weight,
                "rrf_k": DEFAULT_RRF_K,
                "fetch_limit": fetch_limit,
                "candidate_limit": candidate_limit,
            },
        )
        rows = [dict(row) for row in result.mappings().all()]
        parents = deduplicate_parent_rows(rows)
        if not parents:
            return []

        for parent in parents:
            parent.score = normalize_rrf_score(
                parent.score,
                dense_weight=dense_weight,
                lexical_weight=lexical_weight,
                rrf_k=DEFAULT_RRF_K,
            )

        if use_reranker and parents:
            candidates = [
                RerankCandidate(id=str(p.parent_id), text=p.parent_content, score=p.score)
                for p in parents[: max(top_k * 3, 15)]
            ]
            reranked = await self.reranker.rerank(cleaned_query, candidates, top_n=top_k)
            if reranked:
                by_id = {str(p.parent_id): p for p in parents}
                ordered: list[RetrievedParent] = []
                for item in reranked:
                    clamped = min(1.0, max(0.0, float(item.score)))
                    if clamped < self.min_reranker_score:
                        continue
                    parent = by_id.get(item.id)
                    if parent is not None:
                        parent.score = clamped
                        ordered.append(parent)
                return ordered[:top_k]

        return parents[:top_k]
