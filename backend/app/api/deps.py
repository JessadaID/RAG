"""FastAPI dependency injection providers."""

import hmac
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from uuid import UUID

import httpx
from arq.connections import ArqRedis
from fastapi import Depends, Header, Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.exceptions import ForbiddenError, UnauthorizedError
from app.core.redis import JobProgressStore
from app.core.security import (
    ALL_PERMISSIONS_SET,
    AUTH_COOKIE_NAME,
    decode_access_token,
    normalize_permissions,
)
from app.core.storage import LocalStorageService
from app.models.user import User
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
from app.services.auth import AuthService
from app.services.chat import ChatService
from app.services.retrieval import RetrievalService
from app.services.runtime_settings import resolve_effective_settings


@dataclass(frozen=True)
class AuthPrincipal:
    """Authenticated portal principal resolved from JWT cookie/bearer or ADMIN_API_KEY."""

    user_id: UUID | None
    username: str
    permissions: frozenset[str]
    is_virtual_admin: bool = False


def get_app_settings() -> Settings:
    return get_settings()


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    session_factory = request.app.state.session_factory
    async with session_factory() as session:
        yield session


def _extract_bearer_token(authorization: str | None) -> str:
    if authorization and authorization.strip().lower().startswith("bearer "):
        return authorization.strip()[7:].strip()
    return ""


async def get_current_principal(
    request: Request,
    authorization: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    session: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AuthPrincipal:
    """Resolve current admin portal principal supporting JWT, ADMIN_API_KEY, and dev mode."""
    jwt_secret = settings.jwt_secret_key.strip()
    admin_key = settings.admin_api_key.strip()
    bearer_token = _extract_bearer_token(authorization)
    cookie_token = (request.cookies.get(AUTH_COOKIE_NAME) or "").strip()

    # Break-glass or legacy ADMIN_API_KEY header check
    if admin_key:
        candidate_key = x_admin_key.strip() if x_admin_key else bearer_token
        if candidate_key and hmac.compare_digest(candidate_key, admin_key):
            return AuthPrincipal(
                user_id=None,
                username="admin-key",
                permissions=ALL_PERMISSIONS_SET,
                is_virtual_admin=True,
            )

    # Open dev/test mode when neither JWT_SECRET_KEY nor ADMIN_API_KEY is configured
    if not jwt_secret and not admin_key:
        return AuthPrincipal(
            user_id=None,
            username="dev-admin",
            permissions=ALL_PERMISSIONS_SET,
            is_virtual_admin=True,
        )

    # Legacy ADMIN_API_KEY-only mode
    if not jwt_secret and admin_key:
        raise UnauthorizedError("Invalid or missing admin API key.")

    # JWT mode: validate token and fetch live user state from PostgreSQL
    token = bearer_token or cookie_token
    if not token:
        raise UnauthorizedError("Authentication required.")

    payload = decode_access_token(token, settings)
    user_id = UUID(str(payload["sub"]))
    user = await session.get(User, user_id)
    # Guard isinstance because unit-test fake sessions may ignore the model arg.
    if not isinstance(user, User):
        raise UnauthorizedError("User account no longer exists.")
    if not user.is_active:
        raise ForbiddenError("This account has been disabled.")

    return AuthPrincipal(
        user_id=user.id,
        username=user.username,
        permissions=frozenset(normalize_permissions(user.permissions_json or [])),
        is_virtual_admin=False,
    )


def require_permission(*any_of: str) -> Callable[..., object]:
    """Dependency factory requiring the principal to hold at least one listed permission."""

    async def _checker(
        principal: AuthPrincipal = Depends(get_current_principal),
    ) -> AuthPrincipal:
        if any_of and not any(perm in principal.permissions for perm in any_of):
            raise ForbiddenError("You do not have permission to access this resource.")
        return principal

    return _checker


def require_admin_auth(
    authorization: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Enforce optional ADMIN_API_KEY on management endpoints when configured."""
    expected = settings.admin_api_key.strip()
    if not expected:
        return
    provided = _extract_bearer_token(authorization) or (
        x_admin_key.strip() if x_admin_key else ""
    )
    if not provided or not hmac.compare_digest(provided, expected):
        raise UnauthorizedError("Invalid or missing admin API key.")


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


def get_auth_service() -> AuthService:
    return AuthService()
