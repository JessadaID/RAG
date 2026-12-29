"""FastAPI dependency injection providers."""

import hmac
from collections.abc import AsyncIterator

import httpx
from arq.connections import ArqRedis
from fastapi import Depends, Header, Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.exceptions import UnauthorizedError
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.providers.base import (
    ContextualizerProvider,
    PromptGuardProvider,
    QueryRewriterProvider,
    RerankerProvider,
)
from app.providers.contextualizer import create_contextualizer
from app.providers.embedding import OllamaEmbeddingProvider
from app.providers.llm import OpenAICompatibleLLMProvider
from app.providers.ocr import OpenThaiOCRProvider
from app.providers.prompt_guard import create_prompt_guard
from app.providers.query_rewriter import create_query_rewriter
from app.providers.reranker import create_reranker
from app.services.analytics import AnalyticsService
from app.services.api_keys import ApiKeyService
from app.services.chat import ChatService
from app.services.retrieval import RetrievalService
from app.services.runtime_settings import resolve_effective_settings


def get_app_settings() -> Settings:
    return get_settings()


def require_admin_auth(
    authorization: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Enforce optional ADMIN_API_KEY on management endpoints when configured."""
    expected = settings.admin_api_key.strip()
    if not expected:
        return
    provided = ""
    if authorization and authorization.strip().lower().startswith("bearer "):
        provided = authorization.strip()[7:].strip()
    elif x_admin_key:
        provided = x_admin_key.strip()
    if not provided or not hmac.compare_digest(provided, expected):
        raise UnauthorizedError("Invalid or missing admin API key.")


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    session_factory = request.app.state.session_factory
    async with session_factory() as session:
        yield session


async def get_effective_settings(
    session: AsyncSession = Depends(get_db),
    base: Settings = Depends(get_app_settings),
) -> Settings:
    """Resolve effective runtime Settings (DB Override > .env)."""
    return await resolve_effective_settings(session, base)


def get_redis(request: Request) -> Redis:
    return request.app.state.redis


def get_arq_pool(request: Request) -> ArqRedis:
    return request.app.state.arq_pool


def get_http_client(request: Request) -> httpx.AsyncClient:
    return request.app.state.http_client


def get_storage(request: Request) -> LocalStorageService:
    return request.app.state.storage


def get_progress_store(request: Request) -> JobProgressStore:
    return request.app.state.progress_store


def get_ocr_provider(
    request: Request,
    settings: Settings = Depends(get_effective_settings),
) -> OpenThaiOCRProvider:
    return OpenThaiOCRProvider(get_http_client(request), settings)


def get_embedding_provider(request: Request) -> OllamaEmbeddingProvider:
    return OllamaEmbeddingProvider(get_http_client(request), get_app_settings())


def get_llm_provider(
    request: Request,
    settings: Settings = Depends(get_effective_settings),
) -> OpenAICompatibleLLMProvider:
    return OpenAICompatibleLLMProvider(get_http_client(request), settings)


def get_reranker_provider(
    request: Request,
    settings: Settings = Depends(get_effective_settings),
) -> RerankerProvider:
    return create_reranker(get_http_client(request), settings)


def get_prompt_guard_provider(
    request: Request,
    settings: Settings = Depends(get_effective_settings),
) -> PromptGuardProvider:
    return create_prompt_guard(get_http_client(request), settings)


def get_query_rewriter_provider(
    request: Request,
    settings: Settings = Depends(get_effective_settings),
) -> QueryRewriterProvider:
    return create_query_rewriter(get_http_client(request), settings)


def get_contextualizer_provider(
    request: Request,
    settings: Settings = Depends(get_effective_settings),
) -> ContextualizerProvider:
    return create_contextualizer(get_http_client(request), settings)


def get_retrieval_service(
    settings: Settings = Depends(get_effective_settings),
    embedding: OllamaEmbeddingProvider = Depends(get_embedding_provider),
    reranker: RerankerProvider = Depends(get_reranker_provider),
) -> RetrievalService:
    return RetrievalService(
        embedding_provider=embedding,
        reranker=reranker,
        min_vector_similarity=settings.retrieval_min_vector_similarity,
        exact_lexical_trgm_threshold=settings.retrieval_exact_lexical_trgm_threshold,
        min_reranker_score=settings.retrieval_min_reranker_score,
    )


def get_chat_service(
    settings: Settings = Depends(get_effective_settings),
    llm_provider: OpenAICompatibleLLMProvider = Depends(get_llm_provider),
    retrieval_service: RetrievalService = Depends(get_retrieval_service),
    prompt_guard: PromptGuardProvider = Depends(get_prompt_guard_provider),
    query_rewriter: QueryRewriterProvider = Depends(get_query_rewriter_provider),
) -> ChatService:
    return ChatService(
        settings=settings,
        llm_provider=llm_provider,
        retrieval_service=retrieval_service,
        prompt_guard=prompt_guard,
        query_rewriter=query_rewriter,
    )


def get_api_key_service() -> ApiKeyService:
    return ApiKeyService()


def get_analytics_service() -> AnalyticsService:
    return AnalyticsService()
