"""FastAPI dependency injection providers."""

from collections.abc import AsyncIterator

import httpx
from arq.connections import ArqRedis
from fastapi import Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.redis import CacheService
from app.core.storage import LocalStorageService
from app.providers.embedding import OllamaEmbeddingProvider
from app.providers.llm import GroqLLMProvider
from app.providers.ocr import OpenThaiOCRProvider
from app.providers.reranker import create_reranker
from app.services.chat import ChatService
from app.services.retrieval import RetrievalService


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


def get_cache(request: Request) -> CacheService:
    return request.app.state.cache


def get_ocr_provider(request: Request) -> OpenThaiOCRProvider:
    return OpenThaiOCRProvider(get_http_client(request), get_app_settings())


def get_embedding_provider(request: Request) -> OllamaEmbeddingProvider:
    return OllamaEmbeddingProvider(get_http_client(request), get_app_settings(), get_cache(request))


def get_llm_provider(request: Request) -> GroqLLMProvider:
    return GroqLLMProvider(get_http_client(request), get_app_settings())


def get_retrieval_service(request: Request) -> RetrievalService:
    settings = get_app_settings()
    embedding = get_embedding_provider(request)
    reranker = create_reranker(get_http_client(request), settings)
    return RetrievalService(embedding_provider=embedding, reranker=reranker)


def get_chat_service(request: Request) -> ChatService:
    return ChatService(
        settings=get_app_settings(),
        cache=get_cache(request),
        llm_provider=get_llm_provider(request),
        retrieval_service=get_retrieval_service(request),
    )
