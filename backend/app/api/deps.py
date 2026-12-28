"""FastAPI dependency injection providers."""

from collections.abc import AsyncIterator

import httpx
from arq.connections import ArqRedis
from fastapi import Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from app.providers.base import PromptGuardProvider, QueryRewriterProvider, RerankerProvider
from app.providers.embedding import OllamaEmbeddingProvider
from app.providers.llm import GroqLLMProvider
from app.providers.ocr import OpenThaiOCRProvider
from app.providers.prompt_guard import create_prompt_guard
from app.providers.query_rewriter import create_query_rewriter
from app.providers.reranker import create_reranker
from app.services.chat import ChatService
from app.services.retrieval import RetrievalService
from app.tools import ToolExecutor, ToolRegistry, create_default_registry


def get_app_settings() -> Settings:
    return get_settings()


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    session_factory = request.app.state.session_factory
    async with session_factory() as session:
        yield session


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


def get_ocr_provider(request: Request) -> OpenThaiOCRProvider:
    return OpenThaiOCRProvider(get_http_client(request), get_app_settings())


def get_embedding_provider(request: Request) -> OllamaEmbeddingProvider:
    return OllamaEmbeddingProvider(get_http_client(request), get_app_settings())


def get_llm_provider(request: Request) -> GroqLLMProvider:
    return GroqLLMProvider(get_http_client(request), get_app_settings())


def get_reranker_provider(request: Request) -> RerankerProvider:
    return create_reranker(get_http_client(request), get_app_settings())


def get_prompt_guard_provider(request: Request) -> PromptGuardProvider:
    return create_prompt_guard(get_http_client(request), get_app_settings())


def get_query_rewriter_provider(request: Request) -> QueryRewriterProvider:
    return create_query_rewriter(get_http_client(request), get_app_settings())


def get_retrieval_service(request: Request) -> RetrievalService:
    settings = get_app_settings()
    embedding = get_embedding_provider(request)
    reranker = get_reranker_provider(request)
    return RetrievalService(
        embedding_provider=embedding,
        reranker=reranker,
        min_vector_similarity=settings.retrieval_min_vector_similarity,
        exact_lexical_trgm_threshold=settings.retrieval_exact_lexical_trgm_threshold,
        min_reranker_score=settings.retrieval_min_reranker_score,
    )


def get_tool_registry(request: Request) -> ToolRegistry:
    registry = getattr(request.app.state, "tool_registry", None)
    if registry is None:
        registry = create_default_registry()
        request.app.state.tool_registry = registry
    return registry


def get_tool_executor(request: Request) -> ToolExecutor:
    settings = get_app_settings()
    return ToolExecutor(
        registry=get_tool_registry(request),
        timeout_seconds=settings.tools_timeout_seconds,
        max_output_chars=settings.tools_max_output_chars,
    )


def get_chat_service(request: Request) -> ChatService:
    return ChatService(
        settings=get_app_settings(),
        llm_provider=get_llm_provider(request),
        retrieval_service=get_retrieval_service(request),
        prompt_guard=get_prompt_guard_provider(request),
        query_rewriter=get_query_rewriter_provider(request),
        tool_registry=get_tool_registry(request),
        tool_executor=get_tool_executor(request),
        http_client=get_http_client(request),
    )
