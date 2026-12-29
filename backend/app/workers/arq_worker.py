"""ARQ async Redis worker for background PDF OCR and re-indexing jobs."""

from typing import Any
from uuid import UUID

import httpx
from arq.connections import RedisSettings
from redis.asyncio import Redis

from app.core.config import Settings, get_settings
from app.core.database import create_engine_and_sessionmaker
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.providers.contextualizer import create_contextualizer
from app.providers.embedding import OllamaEmbeddingProvider
from app.providers.ocr import OpenThaiOCRProvider
from app.services.ingestion import IngestionService
from app.services.runtime_settings import resolve_effective_settings


async def startup(ctx: dict[str, Any]) -> None:
    """Initialize shared worker resources (DB pool, Redis, HTTP client, base Providers)."""
    settings = get_settings()
    engine, session_factory = create_engine_and_sessionmaker(settings)
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    http_client = httpx.AsyncClient()

    ctx["settings"] = settings
    ctx["engine"] = engine
    ctx["session_factory"] = session_factory
    ctx["redis"] = redis_client
    ctx["http_client"] = http_client
    ctx["storage"] = LocalStorageService(settings.resolved_storage_dir)
    ctx["progress_store"] = JobProgressStore(redis_client)
    ctx["embedding_provider"] = OllamaEmbeddingProvider(http_client, settings)


def _build_ingestion_service(
    ctx: dict[str, Any],
    effective_settings: Settings,
) -> IngestionService:
    """Build IngestionService with per-job effective OCR and contextualizer settings."""
    ocr_provider = OpenThaiOCRProvider(ctx["http_client"], effective_settings)
    contextualizer = create_contextualizer(ctx["http_client"], effective_settings)
    return IngestionService(
        storage=ctx["storage"],
        progress_store=ctx["progress_store"],
        ocr_provider=ocr_provider,
        embedding_provider=ctx["embedding_provider"],
        contextualizer=contextualizer,
        contextualizer_concurrency=effective_settings.contextualizer_concurrency,
    )


async def shutdown(ctx: dict[str, Any]) -> None:
    """Cleanly dispose worker connections on exit."""
    http_client: httpx.AsyncClient | None = ctx.get("http_client")
    if http_client is not None:
        await http_client.aclose()

    redis_client: Redis | None = ctx.get("redis")
    if redis_client is not None:
        await redis_client.aclose()

    engine = ctx.get("engine")
    if engine is not None:
        await engine.dispose()


async def ingest_document_job(ctx: dict[str, Any], document_id_str: str) -> dict[str, Any]:
    """ARQ background task: run OpenThai 2.1 OCR and index a document."""
    session_factory = ctx["session_factory"]
    job_id = str(ctx.get("job_id", ""))
    doc_id = UUID(document_id_str)

    async with session_factory() as session:
        effective = await resolve_effective_settings(
            session, ctx["settings"], force_refresh=True
        )
        ingestion = _build_ingestion_service(ctx, effective)
        doc = await ingestion.ingest_document(session, doc_id, job_id=job_id)
        return {
            "document_id": str(doc.id),
            "status": doc.status,
            "page_count": doc.page_count,
            "chunk_count": doc.chunk_count,
        }


async def reindex_document_job(ctx: dict[str, Any], document_id_str: str) -> dict[str, Any]:
    """ARQ background task: re-chunk & re-embed saved Markdown without re-running OCR."""
    session_factory = ctx["session_factory"]
    job_id = str(ctx.get("job_id", ""))
    doc_id = UUID(document_id_str)

    async with session_factory() as session:
        effective = await resolve_effective_settings(
            session, ctx["settings"], force_refresh=True
        )
        ingestion = _build_ingestion_service(ctx, effective)
        doc = await ingestion.reindex_document(session, doc_id, job_id=job_id)
        return {
            "document_id": str(doc.id),
            "status": doc.status,
            "chunk_count": doc.chunk_count,
        }


class WorkerSettings:
    """ARQ worker configuration."""

    functions = [ingest_document_job, reindex_document_job]
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    on_startup = startup
    on_shutdown = shutdown
    max_tries = 3
    job_timeout = 1800
    poll_delay = 0.5
    health_check_interval = 30
