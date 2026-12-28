"""Settings & env-configured model metadata endpoints."""

from fastapi import APIRouter, Depends

from app.api.deps import get_app_settings, get_tool_registry
from app.core.config import Settings
from app.schemas.health import ModelSettingsResponse, ToolMetadataResponse
from app.tools import ToolRegistry

router = APIRouter(prefix="/settings", tags=["Settings"])


@router.get("/models", response_model=ModelSettingsResponse)
async def get_model_settings(
    settings: Settings = Depends(get_app_settings),
    tool_registry: ToolRegistry = Depends(get_tool_registry),
) -> ModelSettingsResponse:
    """Expose .env-configured LLM, Query Rewriter, embedding, OCR, and tool metadata to Frontend."""
    rewriter_base_url = settings.query_rewriter_api_base_url.strip()
    if not rewriter_base_url and settings.query_rewriter_provider == "ollama":
        rewriter_base_url = settings.ollama_base_url.strip()

    return ModelSettingsResponse(
        groq_default_model=settings.effective_llm_model,
        groq_available_models=settings.effective_llm_available_models_list,
        llm_api_base_url=settings.effective_llm_api_base_url,
        embedding_model=settings.embedding_model,
        embedding_dimension=settings.embedding_dimension,
        ocr_model=settings.ocr_model,
        ocr_api_base_url=settings.ocr_api_base_url,
        reranker_provider=settings.reranker_provider,
        reranker_model=settings.reranker_model,
        prompt_guard_provider=settings.prompt_guard_provider,
        prompt_guard_model=settings.prompt_guard_model,
        query_rewriter_provider=settings.query_rewriter_provider,
        query_rewriter_model=settings.query_rewriter_model,
        query_rewriter_api_base_url=rewriter_base_url,
        tools_enabled=settings.tools_enabled,
        tools_max_iterations=settings.tools_max_iterations,
        tools_timeout_seconds=settings.tools_timeout_seconds,
        available_tools=[
            ToolMetadataResponse.model_validate(item) for item in tool_registry.get_metadata()
        ],
    )
