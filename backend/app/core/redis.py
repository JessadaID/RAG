"""Redis-backed ARQ job progress tracking."""

import json
from typing import Any

from redis.asyncio import Redis

from app.core.config import JOB_PROGRESS_TTL_SECONDS

CACHE_PREFIX_PROGRESS = "rag:job:progress"


class JobProgressStore:
    """Persists and retrieves per-page ARQ ingestion/reindex progress in Redis."""

    def __init__(self, redis: Redis) -> None:
        self.redis = redis

    async def set_job_progress(self, job_id: str, progress: dict[str, Any]) -> None:
        """Persist ARQ job progress payload with configured TTL."""
        key = f"{CACHE_PREFIX_PROGRESS}:{job_id}"
        await self.redis.set(
            key,
            json.dumps(progress, ensure_ascii=False),
            ex=JOB_PROGRESS_TTL_SECONDS,
        )

    async def get_job_progress(self, job_id: str) -> dict[str, Any] | None:
        """Retrieve ARQ job progress payload if available."""
        raw = await self.redis.get(f"{CACHE_PREFIX_PROGRESS}:{job_id}")
        if raw is None:
            return None
        return dict(json.loads(raw))
