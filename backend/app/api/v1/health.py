"""System health check and cache management endpoints."""

from typing import Any

from fastapi import APIRouter, Depends
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_cache,
    get_db,
    get_embedding_provider,
    get_llm_provider,
    get_ocr_provider,
    get_redis,
)
from app.core.redis import CacheService
from app.providers.embedding import OllamaEmbeddingProvider
from app.providers.llm import GroqLLMProvider
from app.providers.ocr import OpenThaiOCRProvider
from app.schemas.health import ComponentHealth, SystemHealthResponse

router = APIRouter(prefix="/health", tags=["Health"])


@router.get("", response_model=SystemHealthResponse)
async def system_health(
    session: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
    cache: CacheService = Depends(get_cache),
    ocr_provider: OpenThaiOCRProvider = Depends(get_ocr_provider),
    embedding_provider: OllamaEmbeddingProvider = Depends(get_embedding_provider),
    llm_provider: GroqLLMProvider = Depends(get_llm_provider),
) -> SystemHealthResponse:
    """Inspect health of PostgreSQL (pgvector/pg_trgm), Redis, ARQ, OCR, Ollama, and Groq."""
    # PostgreSQL + extensions check
    pg_details: dict[str, Any] = {}
    try:
        res = await session.execute(
            text("SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm');")
        )
        exts = sorted(row[0] for row in res.all())
        pg_status = "healthy" if ("vector" in exts and "pg_trgm" in exts) else "degraded"
        pg_details = {"extensions": exts}
    except Exception as exc:
        pg_status = "unhealthy"
        pg_details = {"detail": str(exc)}

    # Redis & ARQ queue check
    redis_details: dict[str, Any] = {}
    arq_details: dict[str, Any] = {}
    try:
        pong = await redis.ping()
        redis_status = "healthy" if pong else "unhealthy"
        queue_len = await redis.zcard("arq:queue")
        worker_keys = [k async for k in redis.scan_iter(match="arq:worker-heartbeat*", count=50)]
        arq_status = "healthy" if worker_keys else "degraded"
        arq_details = {
            "queued_jobs": int(queue_len or 0),
            "active_workers": len(worker_keys),
        }
    except Exception as exc:
        redis_status = "unhealthy"
        redis_details = {"detail": str(exc)}
        arq_status = "unhealthy"
        arq_details = {"detail": str(exc)}

    cache_stats = await cache.get_stats() if redis_status == "healthy" else {
        "enabled": cache.enabled,
        "hits": 0,
        "misses": 0,
        "hit_rate_percent": 0.0,
        "memory_used_human": "unavailable",
    }

    ocr_info = await ocr_provider.health_check()
    ollama_info = await embedding_provider.health_check()
    groq_info = await llm_provider.health_check()

    statuses = [
        pg_status,
        redis_status,
        ocr_info.get("status", "unhealthy"),
        ollama_info.get("status", "unhealthy"),
        groq_info.get("status", "unhealthy"),
    ]
    overall = "healthy" if all(s == "healthy" for s in statuses) else "degraded"

    return SystemHealthResponse(
        status=overall,
        postgres=ComponentHealth(status=pg_status, details=pg_details),
        redis=ComponentHealth(
            status=redis_status,
            details={**redis_details, "cache_enabled": cache.enabled},
        ),
        arq_worker=ComponentHealth(status=arq_status, details=arq_details),
        ocr_server=ComponentHealth(
            status=str(ocr_info.get("status", "unhealthy")), details=ocr_info
        ),
        ollama=ComponentHealth(
            status=str(ollama_info.get("status", "unhealthy")), details=ollama_info
        ),
        groq=ComponentHealth(
            status=str(groq_info.get("status", "unhealthy")), details=groq_info
        ),
        cache_stats=cache_stats,
    )


@router.post("/cache/clear")
async def clear_cache(cache: CacheService = Depends(get_cache)) -> dict[str, Any]:
    """Flush RAG embedding and answer cache keys without interrupting ARQ jobs."""
    deleted = await cache.flush_cache()
    return {"cleared_keys": deleted, "cache_enabled": cache.enabled}
