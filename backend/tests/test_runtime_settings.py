"""Unit, API, and ARQ worker tests for DB-override runtime settings (Phase 1 MVP 14 keys)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.deps import get_app_settings, get_db
from app.api.v1.router import api_router
from app.core.config import Settings
from app.core.exceptions import register_exception_handlers
from app.models.app_setting import AppSetting
from app.services.runtime_settings import (
    RUNTIME_SETTINGS_ID,
    RUNTIME_SETTINGS_KEYS,
    apply_runtime_overrides,
    extract_runtime_values,
    invalidate_runtime_settings_cache,
)
from app.workers import arq_worker


@pytest.fixture(autouse=True)
def _clear_runtime_cache():
    invalidate_runtime_settings_cache()
    yield
    invalidate_runtime_settings_cache()


class _FakeAppSettingSession:
    def __init__(self, initial_overrides: dict[str, Any] | None = None) -> None:
        self.row: AppSetting | None = None
        if initial_overrides is not None:
            self.row = AppSetting(
                id=RUNTIME_SETTINGS_ID,
                overrides_json=dict(initial_overrides),
                updated_at=datetime.now(UTC),
            )

    async def get(self, model: object, ident: object) -> object | None:
        if model is AppSetting and ident == RUNTIME_SETTINGS_ID:
            return self.row
        return None

    def add(self, obj: object) -> None:
        if isinstance(obj, AppSetting):
            self.row = obj

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: object) -> None:
        if isinstance(obj, AppSetting) and obj.updated_at is None:
            obj.updated_at = datetime.now(UTC)


def _build_runtime_test_app(
    settings: Settings,
    fake_session: _FakeAppSettingSession,
) -> FastAPI:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(api_router)

    async def override_db() -> AsyncIterator[_FakeAppSettingSession]:
        yield fake_session

    app.dependency_overrides[get_app_settings] = lambda: settings
    app.dependency_overrides[get_db] = override_db
    return app


def test_apply_runtime_overrides_precedence_and_secret_whitelist() -> None:
    base = Settings(
        admin_api_key="env-admin-secret",
        llm_api_key="env-llm-secret",
        database_url="postgresql+asyncpg://env:env@localhost:5432/envdb",
        llm_model="qwen3:8b",
        retrieval_min_vector_similarity=0.55,
    )

    assert apply_runtime_overrides(base, {}) is base

    effective = apply_runtime_overrides(
        base,
        {
            "llm_model": "qwen3:14b",
            "retrieval_min_vector_similarity": 0.72,
            "admin_api_key": "hacked",
            "llm_api_key": "hacked",
            "database_url": "postgresql+asyncpg://evil/evil",
        },
    )
    assert effective.llm_model == "qwen3:14b"
    assert effective.retrieval_min_vector_similarity == 0.72
    assert effective.admin_api_key == "env-admin-secret"
    assert effective.llm_api_key == "env-llm-secret"
    assert effective.database_url == "postgresql+asyncpg://env:env@localhost:5432/envdb"


def test_apply_runtime_overrides_skips_corrupt_value_without_crashing() -> None:
    base = Settings(retrieval_min_vector_similarity=0.55, llm_model="qwen3:8b")
    effective = apply_runtime_overrides(
        base,
        {
            "retrieval_min_vector_similarity": 9.9,
            "llm_model": "qwen3:14b",
        },
    )
    assert effective.retrieval_min_vector_similarity == 0.55
    assert effective.llm_model == "qwen3:14b"


async def test_runtime_settings_api_patch_clear_reset_and_models_sync() -> None:
    base = Settings(
        llm_model="qwen3:8b",
        llm_available_models="qwen3:8b",
        reranker_provider="disabled",
        no_context_refusal_enabled=True,
        external_api_public_base_url="http://localhost:8000",
    )
    fake_session = _FakeAppSettingSession()
    app = _build_runtime_test_app(base, fake_session)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res_get = await client.get("/api/v1/settings/runtime")
        assert res_get.status_code == 200
        body = res_get.json()
        assert body["overridden_keys"] == []
        assert body["defaults"]["llm_model"] == "qwen3:8b"
        assert body["effective"]["llm_model"] == "qwen3:8b"

        res_patch = await client.patch(
            "/api/v1/settings/runtime",
            json={
                "llm_model": "qwen3:14b",
                "llm_available_models": "qwen3:8b,qwen3:14b",
                "reranker_provider": "http",
                "no_context_refusal_enabled": False,
                "external_api_public_base_url": "https://rag.example.com/",
            },
        )
        assert res_patch.status_code == 200
        patched = res_patch.json()
        assert patched["effective"]["llm_model"] == "qwen3:14b"
        assert patched["effective"]["reranker_provider"] == "http"
        assert patched["effective"]["no_context_refusal_enabled"] is False
        assert patched["effective"]["external_api_public_base_url"] == "https://rag.example.com"
        assert patched["defaults"]["llm_model"] == "qwen3:8b"
        assert set(patched["overridden_keys"]) == {
            "external_api_public_base_url",
            "llm_available_models",
            "llm_model",
            "no_context_refusal_enabled",
            "reranker_provider",
        }

        res_models = await client.get("/api/v1/settings/models")
        assert res_models.status_code == 200
        models_body = res_models.json()
        assert models_body["llm_default_model"] == "qwen3:14b"
        assert models_body["llm_available_models"] == ["qwen3:8b", "qwen3:14b"]
        assert models_body["reranker_provider"] == "http"
        assert models_body["no_context_refusal_enabled"] is False

        # Clear single override via null
        res_clear = await client.patch("/api/v1/settings/runtime", json={"llm_model": None})
        assert res_clear.status_code == 200
        cleared = res_clear.json()
        assert cleared["effective"]["llm_model"] == "qwen3:8b"
        assert "llm_model" not in cleared["overridden_keys"]
        assert "reranker_provider" in cleared["overridden_keys"]

        # Reset all overrides back to .env
        res_reset = await client.patch("/api/v1/settings/runtime", json={"reset_all": True})
        assert res_reset.status_code == 200
        reset_body = res_reset.json()
        assert reset_body["overridden_keys"] == []
        assert reset_body["effective"] == reset_body["defaults"]


async def test_runtime_settings_validation_and_admin_auth() -> None:
    base = Settings(admin_api_key="top-secret")
    fake_session = _FakeAppSettingSession()
    app = _build_runtime_test_app(base, fake_session)
    headers = {"X-Admin-Key": "top-secret"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/settings/runtime")).status_code == 401
        assert (
            await client.patch("/api/v1/settings/runtime", json={"llm_model": "x"})
        ).status_code == 401

        assert (
            await client.patch(
                "/api/v1/settings/runtime",
                headers=headers,
                json={"retrieval_min_vector_similarity": 1.5},
            )
        ).status_code == 422
        assert (
            await client.patch(
                "/api/v1/settings/runtime",
                headers=headers,
                json={"reranker_provider": "invalid"},
            )
        ).status_code == 422
        assert (
            await client.patch(
                "/api/v1/settings/runtime",
                headers=headers,
                json={"external_api_public_base_url": "ftp://bad.example"},
            )
        ).status_code == 422
        assert (
            await client.patch(
                "/api/v1/settings/runtime",
                headers=headers,
                json={"admin_api_key": "override-attempt"},
            )
        ).status_code == 422


def test_runtime_settings_values_cover_all_39_keys_with_empty_sub_models() -> None:
    base = Settings()
    extracted = extract_runtime_values(base)
    assert len(RUNTIME_SETTINGS_KEYS) == 39
    assert extracted.query_rewriter_model == ""
    assert extracted.contextualizer_model == ""
    assert extracted.ocr_render_dpi == 200


async def test_runtime_settings_advanced_tuning_and_validation() -> None:
    base = Settings(
        ocr_render_dpi=200,
        query_rewriter_model="",
        prompt_guard_block_controversial=False,
        contextualizer_concurrency=4,
    )
    fake_session = _FakeAppSettingSession()
    app = _build_runtime_test_app(base, fake_session)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res_patch = await client.patch(
            "/api/v1/settings/runtime",
            json={
                "ocr_render_dpi": 300,
                "query_rewriter_model": "qwen3:4b",
                "prompt_guard_model": "guard-v2",
                "prompt_guard_block_controversial": True,
                "contextualizer_model": "ctx-mini",
                "contextualizer_concurrency": 8,
            },
        )
        assert res_patch.status_code == 200
        body = res_patch.json()
        assert body["effective"]["ocr_render_dpi"] == 300
        assert body["effective"]["prompt_guard_block_controversial"] is True
        assert body["effective"]["contextualizer_concurrency"] == 8

        res_models = await client.get("/api/v1/settings/models")
        assert res_models.status_code == 200
        models = res_models.json()
        assert models["query_rewriter_model"] == "qwen3:4b"
        assert models["prompt_guard_model"] == "guard-v2"
        assert models["contextualizer_model"] == "ctx-mini"

        assert (
            await client.patch("/api/v1/settings/runtime", json={"ocr_render_dpi": 50})
        ).status_code == 422
        assert (
            await client.patch("/api/v1/settings/runtime", json={"contextualizer_concurrency": 99})
        ).status_code == 422
        assert (
            await client.patch("/api/v1/settings/runtime", json={"query_rewriter_temperature": 2.0})
        ).status_code == 422


async def test_arq_worker_resolves_ocr_and_contextualizer_overrides_per_job() -> None:
    base = Settings(
        contextualizer_provider="disabled",
        contextualizer_concurrency=4,
        ocr_render_dpi=200,
        ocr_timeout_seconds=120.0,
    )
    fake_session = _FakeAppSettingSession(
        {
            "contextualizer_provider": "ollama",
            "contextualizer_concurrency": 7,
            "ocr_render_dpi": 300,
            "ocr_timeout_seconds": 180.0,
        }
    )
    doc_id = uuid4()
    seen_providers: list[str] = []
    seen_ocr: list[tuple[int, float]] = []
    seen_concurrency: list[int] = []

    @asynccontextmanager
    async def fake_session_factory():
        yield fake_session

    class _FakeIngestion:
        def __init__(self, **kwargs: Any) -> None:
            seen_concurrency.append(int(kwargs["contextualizer_concurrency"]))

        async def ingest_document(self, session: object, doc_uuid: object, job_id: str = ""):
            _ = (session, job_id)
            return SimpleNamespace(id=doc_uuid, status="ready", page_count=1, chunk_count=2)

    def fake_create_contextualizer(http_client: object, settings: Settings) -> object:
        _ = http_client
        seen_providers.append(settings.contextualizer_provider)
        return object()

    def fake_ocr_provider(http_client: object, settings: Settings) -> object:
        _ = http_client
        seen_ocr.append((settings.ocr_render_dpi, settings.ocr_timeout_seconds))
        return object()

    ctx: dict[str, Any] = {
        "settings": base,
        "session_factory": fake_session_factory,
        "http_client": object(),
        "storage": object(),
        "progress_store": object(),
        "embedding_provider": object(),
        "job_id": "job-1",
    }

    with (
        patch.object(arq_worker, "OpenThaiOCRProvider", side_effect=fake_ocr_provider),
        patch.object(arq_worker, "create_contextualizer", side_effect=fake_create_contextualizer),
        patch.object(arq_worker, "IngestionService", side_effect=_FakeIngestion),
    ):
        result = await arq_worker.ingest_document_job(ctx, str(doc_id))

    assert result["status"] == "ready"
    assert seen_providers == ["ollama"]
    assert seen_ocr == [(300, 180.0)]
    assert seen_concurrency == [7]
