"""Tests for Redis CacheService: CACHE_ENABLED toggle, versioning, and safe flush."""

from uuid import uuid4

from app.core.redis import CacheService
from tests.conftest import FakeRedis


async def test_cache_enabled_and_collection_version_invalidation() -> None:
    fake_redis = FakeRedis()
    cache = CacheService(fake_redis, enabled=True)  # type: ignore[arg-type]
    col_id = uuid4()

    await cache.set_embedding("bge-m3:latest", "สวัสดี", [0.1, 0.2])
    assert await cache.get_embedding("bge-m3:latest", "สวัสดี") == [0.1, 0.2]

    params = {"top_k": 5}
    await cache.set_answer(col_id, "คำถามทดสอบ", "llama-3.3-70b", params, {"content": "คำตอบ v1"})
    hit = await cache.get_answer(col_id, "คำถามทดสอบ", "llama-3.3-70b", params)
    assert hit == {"content": "คำตอบ v1"}

    # Bump version invalidates answer cache immediately
    new_ver = await cache.bump_collection_version(col_id)
    assert new_ver == 1
    assert await cache.get_answer(col_id, "คำถามทดสอบ", "llama-3.3-70b", params) is None


async def test_cache_disabled_via_env_is_noop_while_progress_works() -> None:
    fake_redis = FakeRedis()
    cache = CacheService(fake_redis, enabled=False)  # type: ignore[arg-type]
    col_id = uuid4()

    await cache.set_embedding("bge-m3:latest", "hello", [1.0, 2.0])
    assert await cache.get_embedding("bge-m3:latest", "hello") is None

    await cache.set_answer(col_id, "q", "m", {}, {"content": "ans"})
    assert await cache.get_answer(col_id, "q", "m", {}) is None

    # ARQ job progress must continue working even when CACHE_ENABLED=false
    await cache.set_job_progress("job-123", {"status": "processing", "percent": 50})
    progress = await cache.get_job_progress("job-123")
    assert progress is not None
    assert progress["percent"] == 50


async def test_flush_cache_preserves_arq_and_progress_keys() -> None:
    fake_redis = FakeRedis()
    cache = CacheService(fake_redis, enabled=True)  # type: ignore[arg-type]
    col_id = uuid4()

    await fake_redis.set("arq:queue:test", "keep-me")
    await cache.set_job_progress("job-999", {"percent": 25})
    await cache.set_embedding("bge-m3:latest", "abc", [0.5])
    await cache.set_answer(col_id, "q", "m", {}, {"content": "cached"})

    deleted = await cache.flush_cache()
    assert deleted == 2
    assert await fake_redis.get("arq:queue:test") == "keep-me"
    assert await cache.get_job_progress("job-999") == {"percent": 25}
