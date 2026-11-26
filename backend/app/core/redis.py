"""Redis multi-layer cache (toggleable via CACHE_ENABLED) and ARQ progress tracking."""

import hashlib
import json
from typing import Any
from uuid import UUID

from redis.asyncio import Redis

from app.core.config import JOB_PROGRESS_TTL_SECONDS

CACHE_PREFIX_EMB = "rag:emb"
CACHE_PREFIX_ANS = "rag:ans"
CACHE_PREFIX_COL_VER = "rag:col"
CACHE_PREFIX_PROGRESS = "rag:job:progress"
STATS_KEY_HITS = "rag:stats:cache_hits"
STATS_KEY_MISSES = "rag:stats:cache_misses"


def hash_text(value: str) -> str:
    """Return stable SHA-256 hex digest for cache key components."""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class CacheService:
    """Redis-backed cache with env toggle, versioned collection invalidation, and job progress."""

    def __init__(
        self,
        redis: Redis,
        *,
        enabled: bool = True,
        embedding_ttl_seconds: int = 604800,
        answer_ttl_seconds: int = 3600,
    ) -> None:
        self.redis = redis
        self.enabled = enabled
        self.embedding_ttl_seconds = embedding_ttl_seconds
        self.answer_ttl_seconds = answer_ttl_seconds

    async def get_collection_version(self, collection_id: UUID | str) -> int:
        """Fetch current collection cache version (defaults to 0)."""
        raw = await self.redis.get(f"{CACHE_PREFIX_COL_VER}:{collection_id}:ver")
        if raw is None:
            return 0
        try:
            return int(raw)
        except (TypeError, ValueError):
            return 0

    async def bump_collection_version(self, collection_id: UUID | str) -> int:
        """Increment collection version so stale answer caches are bypassed immediately."""
        return int(await self.redis.incr(f"{CACHE_PREFIX_COL_VER}:{collection_id}:ver"))

    async def get_embedding(self, model: str, text: str) -> list[float] | None:
        """Return cached embedding vector if cache is enabled and entry exists."""
        if not self.enabled:
            return None
        key = f"{CACHE_PREFIX_EMB}:{model}:{hash_text(text.strip())}"
        raw = await self.redis.get(key)
        if raw is None:
            await self.redis.incr(STATS_KEY_MISSES)
            return None
        await self.redis.incr(STATS_KEY_HITS)
        data = json.loads(raw)
        return [float(x) for x in data]

    async def set_embedding(self, model: str, text: str, vector: list[float]) -> None:
        """Store embedding vector in Redis if cache is enabled."""
        if not self.enabled:
            return
        key = f"{CACHE_PREFIX_EMB}:{model}:{hash_text(text.strip())}"
        await self.redis.set(key, json.dumps(vector), ex=self.embedding_ttl_seconds)

    async def get_answer(
        self,
        collection_id: UUID | str,
        query: str,
        model: str,
        params: dict[str, Any],
    ) -> dict[str, Any] | None:
        """Return cached RAG answer + citations if cache is enabled."""
        if not self.enabled:
            return None
        version = await self.get_collection_version(collection_id)
        payload_sig = json.dumps(
            {"query": query.strip(), "model": model, "params": params},
            sort_keys=True,
            ensure_ascii=False,
        )
        key = f"{CACHE_PREFIX_ANS}:{collection_id}:v{version}:{hash_text(payload_sig)}"
        raw = await self.redis.get(key)
        if raw is None:
            await self.redis.incr(STATS_KEY_MISSES)
            return None
        await self.redis.incr(STATS_KEY_HITS)
        return dict(json.loads(raw))

    async def set_answer(
        self,
        collection_id: UUID | str,
        query: str,
        model: str,
        params: dict[str, Any],
        response_payload: dict[str, Any],
    ) -> None:
        """Store RAG answer + citations under versioned collection key if cache is enabled."""
        if not self.enabled:
            return
        version = await self.get_collection_version(collection_id)
        payload_sig = json.dumps(
            {"query": query.strip(), "model": model, "params": params},
            sort_keys=True,
            ensure_ascii=False,
        )
        key = f"{CACHE_PREFIX_ANS}:{collection_id}:v{version}:{hash_text(payload_sig)}"
        await self.redis.set(
            key,
            json.dumps(response_payload, ensure_ascii=False),
            ex=self.answer_ttl_seconds,
        )

    async def set_job_progress(self, job_id: str, progress: dict[str, Any]) -> None:
        """Persist ARQ job progress (always active even when CACHE_ENABLED=false)."""
        key = f"{CACHE_PREFIX_PROGRESS}:{job_id}"
        await self.redis.set(
            key,
            json.dumps(progress, ensure_ascii=False),
            ex=JOB_PROGRESS_TTL_SECONDS,
        )

    async def get_job_progress(self, job_id: str) -> dict[str, Any] | None:
        """Retrieve ARQ job progress payload."""
        raw = await self.redis.get(f"{CACHE_PREFIX_PROGRESS}:{job_id}")
        if raw is None:
            return None
        return dict(json.loads(raw))

    async def get_stats(self) -> dict[str, Any]:
        """Return cache hit/miss counters and Redis memory usage."""
        hits_raw = await self.redis.get(STATS_KEY_HITS)
        misses_raw = await self.redis.get(STATS_KEY_MISSES)
        hits = int(hits_raw or 0)
        misses = int(misses_raw or 0)
        total = hits + misses
        hit_rate = round((hits / total) * 100, 2) if total > 0 else 0.0
        memory_human = "unknown"
        try:
            info = await self.redis.info("memory")
            memory_human = str(info.get("used_memory_human", "unknown"))
        except Exception:
            memory_human = "unknown"
        return {
            "enabled": self.enabled,
            "hits": hits,
            "misses": misses,
            "hit_rate_percent": hit_rate,
            "memory_used_human": memory_human,
        }

    async def flush_cache(self) -> int:
        """Delete only RAG embedding & answer cache keys without touching ARQ queues."""
        deleted = 0
        for prefix in (f"{CACHE_PREFIX_EMB}:*", f"{CACHE_PREFIX_ANS}:*"):
            batch: list[Any] = []
            async for key in self.redis.scan_iter(match=prefix, count=200):
                batch.append(key)
                if len(batch) >= 200:
                    deleted += int(await self.redis.delete(*batch))
                    batch.clear()
            if batch:
                deleted += int(await self.redis.delete(*batch))
        await self.redis.delete(STATS_KEY_HITS, STATS_KEY_MISSES)
        return deleted
