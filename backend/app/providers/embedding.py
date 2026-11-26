"""Ollama dense embedding provider for BAAI/bge-m3 with Redis caching."""

from typing import Any

import httpx

from app.core.config import DEFAULT_EMBEDDING_BATCH_SIZE, Settings
from app.core.exceptions import ProviderError
from app.core.redis import CacheService


class OllamaEmbeddingProvider:
    """Generates 1024-dim dense embeddings using Ollama BAAI/bge-m3."""

    def __init__(
        self,
        http_client: httpx.AsyncClient,
        settings: Settings,
        cache: CacheService,
    ) -> None:
        self.http_client = http_client
        self.base_url = settings.ollama_base_url.rstrip("/")
        self.model = settings.embedding_model
        self.expected_dim = settings.embedding_dimension
        self.cache = cache

    async def _call_ollama_embed(self, inputs: list[str]) -> list[list[float]]:
        if not inputs:
            return []
        url = f"{self.base_url}/api/embed"
        try:
            response = await self.http_client.post(
                url,
                json={"model": self.model, "input": inputs},
                timeout=60.0,
            )
            if response.status_code != 200:
                raise ProviderError(
                    f"Ollama embed failed ({response.status_code}): {response.text[:300]}"
                )
            data = response.json()
            vectors = data.get("embeddings")
            if not isinstance(vectors, list) or len(vectors) != len(inputs):
                raise ProviderError("Ollama returned unexpected embeddings payload shape.")
            for vec in vectors:
                if len(vec) != self.expected_dim:
                    raise ProviderError(
                        f"Expected embedding dim {self.expected_dim}, got {len(vec)}."
                    )
            return [[float(v) for v in vec] for vec in vectors]
        except httpx.HTTPError as exc:
            raise ProviderError(f"Failed to reach Ollama embedding server: {exc}") from exc

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        """Embed multiple texts in batches, reusing cached embeddings when enabled."""
        if not texts:
            return []

        ordered: list[list[float] | None] = [None] * len(texts)
        missing_indices: list[int] = []
        missing_texts: list[str] = []

        for idx, text in enumerate(texts):
            cached = await self.cache.get_embedding(self.model, text)
            if cached is not None and len(cached) == self.expected_dim:
                ordered[idx] = cached
            else:
                missing_indices.append(idx)
                missing_texts.append(text)

        for start in range(0, len(missing_texts), DEFAULT_EMBEDDING_BATCH_SIZE):
            batch_texts = missing_texts[start : start + DEFAULT_EMBEDDING_BATCH_SIZE]
            batch_indices = missing_indices[start : start + DEFAULT_EMBEDDING_BATCH_SIZE]
            vectors = await self._call_ollama_embed(batch_texts)
            for idx, txt, vec in zip(batch_indices, batch_texts, vectors, strict=True):
                ordered[idx] = vec
                await self.cache.set_embedding(self.model, txt, vec)

        return [vec for vec in ordered if vec is not None]

    async def embed_query(self, query: str) -> list[float]:
        """Embed a single search query."""
        vectors = await self.embed_texts([query])
        return vectors[0]

    async def health_check(self) -> dict[str, Any]:
        """Check Ollama server status and confirm embedding model presence."""
        try:
            response = await self.http_client.get(f"{self.base_url}/api/tags", timeout=5.0)
            if response.status_code != 200:
                return {"status": "unhealthy", "detail": f"HTTP {response.status_code}"}
            models = [m.get("name", "") for m in response.json().get("models", [])]
            target_prefix = self.model.split(":")[0]
            has_model = any(name == self.model or name.startswith(target_prefix) for name in models)
            return {
                "status": "healthy" if has_model else "degraded",
                "base_url": self.base_url,
                "model": self.model,
                "model_available": has_model,
            }
        except Exception as exc:
            return {"status": "unhealthy", "base_url": self.base_url, "detail": str(exc)}
