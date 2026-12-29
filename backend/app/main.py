"""FastAPI application factory and lifespan management."""

import logging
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
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Initialize DB engine, Redis ARQ pool/progress store, Local Disk storage, and HTTP client."""
    settings: Settings = get_settings()
    if not settings.jwt_secret_key.strip() and not settings.admin_api_key.strip():
        logger.warning(
            "Neither JWT_SECRET_KEY nor ADMIN_API_KEY is set; "
            "management endpoints are unprotected. "
            "Set JWT_SECRET_KEY in .env before exposing beyond localhost."
        )
    engine, session_factory = create_engine_and_sessionmaker(settings)
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    arq_pool = await create_pool(RedisSettings.from_dsn(settings.redis_url))
    http_client = httpx.AsyncClient()
    storage = LocalStorageService(settings.resolved_storage_dir)
    progress_store = JobProgressStore(redis_client)

    app.state.settings = settings
    app.state.engine = engine
    app.state.session_factory = session_factory
    app.state.redis = redis_client
    app.state.arq_pool = arq_pool
    app.state.http_client = http_client
    app.state.storage = storage
    app.state.progress_store = progress_store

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
        description=(
            "OpenThai 2.1 OCR + BAAI/bge-m3 + PostgreSQL pgvector + Redis ARQ "
            "+ OpenAI-compatible Local LLM"
        ),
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
