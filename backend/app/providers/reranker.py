"""Optional cross-encoder reranker providers (disabled | http | local)."""

from typing import Any

import httpx

from app.core.config import Settings
from app.providers.base import RerankCandidate, RerankerProvider, RerankResult


class DisabledReranker:
    """No-op reranker preserving Hybrid RRF ranking."""

    async def rerank(
        self,
        query: str,
        candidates: list[RerankCandidate],
        top_n: int,
    ) -> list[RerankResult]:
        _ = query
        return [RerankResult(id=c.id, score=c.score) for c in candidates[:top_n]]


class HTTPReranker:
    """Calls a Cohere/Jina/vLLM/TEI-compatible /rerank HTTP endpoint."""

    def __init__(self, http_client: httpx.AsyncClient, settings: Settings) -> None:
        self.http_client = http_client
        self.url = settings.reranker_api_url.strip()
        self.api_key = settings.reranker_api_key.strip()
        self.model = settings.reranker_model

    async def rerank(
        self,
        query: str,
        candidates: list[RerankCandidate],
        top_n: int,
    ) -> list[RerankResult]:
        if not candidates or not self.url:
            return [RerankResult(id=c.id, score=c.score) for c in candidates[:top_n]]

        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        payload: dict[str, Any] = {
            "model": self.model,
            "query": query,
            "documents": [c.text for c in candidates],
            "top_n": top_n,
        }
        try:
            response = await self.http_client.post(
                self.url, json=payload, headers=headers, timeout=20.0
            )
            if response.status_code != 200:
                return [RerankResult(id=c.id, score=c.score) for c in candidates[:top_n]]
            results = response.json().get("results", [])
            ranked: list[RerankResult] = []
            for item in results:
                idx = int(item["index"])
                if 0 <= idx < len(candidates):
                    ranked.append(
                        RerankResult(
                            id=candidates[idx].id,
                            score=float(item.get("relevance_score", item.get("score", 0.0))),
                        )
                    )
            return ranked[:top_n] if ranked else [
                RerankResult(id=c.id, score=c.score) for c in candidates[:top_n]
            ]
        except Exception:
            return [RerankResult(id=c.id, score=c.score) for c in candidates[:top_n]]


def create_reranker(http_client: httpx.AsyncClient, settings: Settings) -> RerankerProvider:
    """Factory creating configured reranker provider from Settings."""
    if settings.reranker_provider == "http" and settings.reranker_api_url.strip():
        return HTTPReranker(http_client=http_client, settings=settings)
    return DisabledReranker()
