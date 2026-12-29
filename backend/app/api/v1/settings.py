"""Settings & env-configured model metadata endpoints."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_app_settings,
    get_current_principal,
    get_db,
    get_effective_settings,
    require_permission,
)
from app.core.config import Settings
from app.schemas.health import (
    ModelSettingsResponse,
    RuntimeSettingsResponse,
    RuntimeSettingsUpdate,
)
from app.services.runtime_settings import (
    get_runtime_settings_response,
    update_runtime_settings,
)

router = APIRouter(prefix="/settings", tags=["Settings"])


@router.get(
    "/models",
    response_model=ModelSettingsResponse,
    dependencies=[Depends(get_current_principal)],
)
async def get_model_settings(
    settings: Settings = Depends(get_effective_settings),
) -> ModelSettingsResponse:
    """Expose effective LLM, Guardrail, Rewriter, Contextualizer, OCR, and embedding info."""
    rewriter_base_url = settings.query_rewriter_api_base_url.strip()
    if not rewriter_base_url and settings.query_rewriter_provider == "ollama":
        rewriter_base_url = settings.ollama_base_url.strip()

    guard_base_url = settings.prompt_guard_api_base_url.strip()
    if not guard_base_url and settings.prompt_guard_provider == "ollama":
        guard_base_url = settings.ollama_base_url.strip()

    ctx_base_url = settings.contextualizer_api_base_url.strip()
    if not ctx_base_url and settings.contextualizer_provider == "ollama":
        ctx_base_url = settings.ollama_base_url.strip()

    return ModelSettingsResponse(
        llm_default_model=settings.llm_model.strip(),
        llm_available_models=settings.llm_available_models_list,
        llm_api_base_url=settings.llm_api_base_url.strip(),
        embedding_model=settings.embedding_model,
        embedding_dimension=settings.embedding_dimension,
        ocr_model=settings.ocr_model,
        ocr_api_base_url=settings.ocr_api_base_url,
        reranker_provider=settings.reranker_provider,
        reranker_model=settings.reranker_model,
        prompt_guard_provider=settings.prompt_guard_provider,
        prompt_guard_model=settings.prompt_guard_model,
        prompt_guard_api_base_url=guard_base_url,
        no_context_refusal_enabled=settings.no_context_refusal_enabled,
        query_rewriter_provider=settings.query_rewriter_provider,
        query_rewriter_model=settings.query_rewriter_model,
        query_rewriter_api_base_url=rewriter_base_url,
        contextualizer_provider=settings.contextualizer_provider,
        contextualizer_model=settings.contextualizer_model,
        contextualizer_api_base_url=ctx_base_url,
    )


@router.get(
    "/runtime",
    response_model=RuntimeSettingsResponse,
    dependencies=[Depends(require_permission("settings:manage"))],
)
async def get_runtime_settings(
    session: AsyncSession = Depends(get_db),
    base: Settings = Depends(get_app_settings),
) -> RuntimeSettingsResponse:
    """Return effective MVP runtime settings alongside .env defaults and overridden keys."""
    return await get_runtime_settings_response(session, base, force_refresh=True)


@router.patch(
    "/runtime",
    response_model=RuntimeSettingsResponse,
    dependencies=[Depends(require_permission("settings:manage"))],
)
async def patch_runtime_settings(
    payload: RuntimeSettingsUpdate,
    session: AsyncSession = Depends(get_db),
    base: Settings = Depends(get_app_settings),
) -> RuntimeSettingsResponse:
    """Override whitelisted runtime settings in PostgreSQL (null clears, reset_all wipes all)."""
    return await update_runtime_settings(session, base, payload)
