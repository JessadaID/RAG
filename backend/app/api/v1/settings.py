"""Settings & env-configured model metadata endpoints."""

from fastapi import APIRouter, Depends

from app.api.deps import get_app_settings
from app.core.config import Settings
from app.schemas.health import ModelSettingsResponse

router = APIRouter(prefix="/settings", tags=["Settings"])


@router.get("/models", response_model=ModelSettingsResponse)
async def get_model_settings(
    settings: Settings = Depends(get_app_settings),
) -> ModelSettingsResponse:
    """Expose .env-configured Groq models, embedding, OCR, and cache flags to Frontend."""
    return ModelSettingsResponse(
        groq_default_model=settings.groq_model,
        groq_rewrite_model=settings.groq_rewrite_model,
        groq_available_models=settings.groq_available_models_list,
        embedding_model=settings.embedding_model,
        embedding_dimension=settings.embedding_dimension,
        ocr_model=settings.ocr_model,
        ocr_api_base_url=settings.ocr_api_base_url,
        cache_enabled=settings.cache_enabled,
        reranker_provider=settings.reranker_provider,
    )
