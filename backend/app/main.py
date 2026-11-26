"""FastAPI application factory and lifespan management."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from redis.asyncio import Redis

from app.api.v1.router import api_router
from app.core.config import Settings, get_settings
from app.core.database import create_engine_and_sessionmaker
from app.core.exceptions import register_exception_handlers
from app.core.redis import CacheService
from app.core.storage import LocalStorageService


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Initialize DB engine, Redis cache, ARQ pool, Local Disk storage, and HTTP client."""
    settings: Settings = get_settings()
    engine, session_factory = create_engine_and_sessionmaker(settings)
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    arq_pool = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    http_client = httpx.AsyncClient()
    storage = LocalStorageService(settings.resolved_storage_dir)
    cache = CacheService(
        redis_client,
        enabled=settings.cache_enabled,
        embedding_ttl_seconds=settings.cache_embedding_ttl_seconds,
        answer_ttl_seconds=settings.cache_answer_ttl_seconds,
    )

    app.state.settings = settings
    app.state.engine = engine
    app.state.session_factory = session_factory
    app.state.redis = redis_client
    app.state.arq_pool = arq_pool
    app.state.http_client = http_client
    app.state.storage = storage
    app.state.cache = cache

    try:
        yield
    finally:
        await http_client.aclose()
        await arq_pool.close()
        await redis_client.aclose()
        await engine.dispose()


def create_app() -> FastAPI:
    """Build and configure FastAPI instance."""
    settings = get_settings()
    app = FastAPI(
        title="Thai RAG System API",
        version="2.0.0",
        description="OpenThai 2.1 OCR Markdown + BAAI/bge-m3 + PostgreSQL pgvector + Redis + Groq",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    register_exception_handlers(app)
    app.include_router(api_router)
    return app


app = create_app()
