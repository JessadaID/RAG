"""System health check endpoints."""

import asyncio
from typing import Any

from fastapi import APIRouter, Depends
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_contextualizer_provider,
    get_db,
    get_embedding_provider,
    get_llm_provider,
    get_ocr_provider,
    get_prompt_guard_provider,
    get_query_rewriter_provider,
    get_redis,
    get_reranker_provider,
)
from app.providers.base import (
    ContextualizerProvider,
    PromptGuardProvider,
    QueryRewriterProvider,
    RerankerProvider,
)
from app.providers.embedding import OllamaEmbeddingProvider
from app.providers.llm import OpenAICompatibleLLMProvider
from app.providers.ocr import OpenThaiOCRProvider
from app.schemas.health import ComponentHealth, SystemHealthResponse

router = APIRouter(prefix="/health", tags=["Health"])

ARQ_HEALTH_CHECK_KEY = "arq:queue:health-check"


@router.get("", response_model=SystemHealthResponse)
async def system_health(
    session: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
    ocr_provider: OpenThaiOCRProvider = Depends(get_ocr_provider),
    embedding_provider: OllamaEmbeddingProvider = Depends(get_embedding_provider),
    llm_provider: OpenAICompatibleLLMProvider = Depends(get_llm_provider),
    reranker: RerankerProvider = Depends(get_reranker_provider),
    prompt_guard: PromptGuardProvider = Depends(get_prompt_guard_provider),
    query_rewriter: QueryRewriterProvider = Depends(get_query_rewriter_provider),
    contextualizer: ContextualizerProvider = Depends(get_contextualizer_provider),
) -> SystemHealthResponse:
    """Inspect health of core services and optional AI components."""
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

    redis_details: dict[str, Any] = {}
    arq_details: dict[str, Any] = {}
    try:
        pong = await redis.ping()
        redis_status = "healthy" if pong else "unhealthy"
        queue_len = await redis.zcard("arq:queue")
        worker_health_raw = await redis.get(ARQ_HEALTH_CHECK_KEY)
        worker_alive = bool(worker_health_raw)
        arq_status = "healthy" if worker_alive else "degraded"
        arq_details = {
            "queued_jobs": int(queue_len or 0),
            "active_workers": 1 if worker_alive else 0,
            "health_check_key": ARQ_HEALTH_CHECK_KEY,
        }
    except Exception as exc:
        redis_status = "unhealthy"
        redis_details = {"detail": str(exc)}
        arq_status = "unhealthy"
        arq_details = {"detail": str(exc)}

    (
        ocr_info,
        ollama_info,
        llm_info,
        reranker_info,
        guard_info,
        rewriter_info,
        ctx_info,
    ) = await asyncio.gather(
        ocr_provider.health_check(),
        embedding_provider.health_check(),
        llm_provider.health_check(),
        reranker.health_check(),
        prompt_guard.health_check(),
        query_rewriter.health_check(),
        contextualizer.health_check(),
    )

    reranker_status = str(reranker_info.get("status", "unhealthy"))
    guard_status = str(guard_info.get("status", "unhealthy"))
    rewriter_status = str(rewriter_info.get("status", "unhealthy"))
    ctx_status = str(ctx_info.get("status", "unhealthy"))
    statuses = [
        pg_status,
        redis_status,
        arq_status,
        str(ocr_info.get("status", "unhealthy")),
        str(ollama_info.get("status", "unhealthy")),
        str(llm_info.get("status", "unhealthy")),
    ]
    for opt_status in (reranker_status, guard_status, rewriter_status, ctx_status):
        if opt_status != "disabled":
            statuses.append(opt_status)
    overall = "healthy" if all(s == "healthy" for s in statuses) else "degraded"

    return SystemHealthResponse(
        status=overall,
        postgres=ComponentHealth(status=pg_status, details=pg_details),
        redis=ComponentHealth(
            status=redis_status,
            details={**redis_details, "role": "arq_queue_and_progress"},
        ),
        arq_worker=ComponentHealth(status=arq_status, details=arq_details),
        ocr_server=ComponentHealth(
            status=str(ocr_info.get("status", "unhealthy")), details=ocr_info
        ),
        ollama=ComponentHealth(
            status=str(ollama_info.get("status", "unhealthy")), details=ollama_info
        ),
        llm=ComponentHealth(
            status=str(llm_info.get("status", "unhealthy")), details=llm_info
        ),
        reranker=ComponentHealth(status=reranker_status, details=reranker_info),
        prompt_guard=ComponentHealth(status=guard_status, details=guard_info),
        query_rewriter=ComponentHealth(status=rewriter_status, details=rewriter_info),
        contextualizer=ComponentHealth(status=ctx_status, details=ctx_info),
    )
