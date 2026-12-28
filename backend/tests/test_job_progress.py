"""Tests for Redis JobProgressStore used by ARQ ingestion/reindex jobs."""

from app.core.redis import CACHE_PREFIX_PROGRESS, JobProgressStore
from tests.conftest import FakeRedis


async def test_job_progress_set_and_get() -> None:
    fake_redis = FakeRedis()
    store = JobProgressStore(fake_redis)  # type: ignore[arg-type]

    assert await store.get_job_progress("missing-job") is None

    payload = {
        "status": "processing",
        "stage": "ocr",
        "current_page": 3,
        "total_pages": 10,
        "percent": 24,
        "message": "OCR page 3/10",
        "error_message": None,
    }
    await store.set_job_progress("job-123", payload)
    assert f"{CACHE_PREFIX_PROGRESS}:job-123" in fake_redis.store

    loaded = await store.get_job_progress("job-123")
    assert loaded == payload
