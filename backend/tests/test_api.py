"""FastAPI API surface tests using dependency overrides."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError as PydanticValidationError

from app.api.deps import (
    get_app_settings,
    get_arq_pool,
    get_contextualizer_provider,
    get_db,
    get_embedding_provider,
    get_llm_provider,
    get_ocr_provider,
    get_progress_store,
    get_prompt_guard_provider,
    get_query_rewriter_provider,
    get_redis,
    get_reranker_provider,
    get_storage,
)
from app.api.v1.health import ARQ_HEALTH_CHECK_KEY
from app.api.v1.router import api_router
from app.core.config import Settings
from app.core.exceptions import register_exception_handlers
from app.core.redis import JobProgressStore
from app.core.storage import LocalStorageService
from tests.conftest import FakeRedis


class _DummySession:
    def __init__(self, col_obj: object | None = None) -> None:
        self.col_obj = col_obj

    async def get(self, model: object, ident: object) -> object | None:
        _ = (model, ident)
        return self.col_obj

    async def execute(self, stmt: object) -> SimpleNamespace:
        _ = stmt
        return SimpleNamespace(all=lambda: [("vector",), ("pg_trgm",)])


def _build_test_app(settings: Settings, storage: LocalStorageService, redis: FakeRedis) -> FastAPI:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(api_router)
    progress_store = JobProgressStore(redis)  # type: ignore[arg-type]

    async def override_db() -> AsyncIterator[_DummySession]:
        col = SimpleNamespace(
            id=uuid4(),
            tenant_id="default",
            slug="general",
            name="General",
            description="Default",
            settings_json={},
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        yield _DummySession(col)

    class _MockProvider:
        async def health_check(self) -> dict[str, str]:
            return {"status": "healthy"}

    class _MockDisabledProvider:
        async def health_check(self) -> dict[str, str]:
            return {"status": "disabled", "provider": "disabled"}

    class _MockArq:
        async def enqueue_job(self, *args: object, **kwargs: object) -> SimpleNamespace:
            _ = (args, kwargs)
            return SimpleNamespace(job_id="arq-test-1")

    app.dependency_overrides[get_app_settings] = lambda: settings
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_redis] = lambda: redis
    app.dependency_overrides[get_progress_store] = lambda: progress_store
    app.dependency_overrides[get_storage] = lambda: storage
    app.dependency_overrides[get_arq_pool] = lambda: _MockArq()
    app.dependency_overrides[get_ocr_provider] = lambda: _MockProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: _MockProvider()
    app.dependency_overrides[get_llm_provider] = lambda: _MockProvider()
    app.dependency_overrides[get_reranker_provider] = lambda: _MockDisabledProvider()
    app.dependency_overrides[get_prompt_guard_provider] = lambda: _MockDisabledProvider()
    app.dependency_overrides[get_query_rewriter_provider] = lambda: _MockDisabledProvider()
    app.dependency_overrides[get_contextualizer_provider] = lambda: _MockDisabledProvider()
    return app


async def test_settings_models_and_health_endpoints(tmp_path) -> None:
    settings = Settings(
        llm_model="qwen3:8b",
        llm_available_models="qwen3:8b,qwen3:14b",
        llm_api_base_url="http://localhost:8080/v1",
        query_rewriter_provider="openai_compatible",
        query_rewriter_api_base_url="http://localhost:9000/v1",
        query_rewriter_model="qwen3-rewriter",
        contextualizer_provider="openai_compatible",
        contextualizer_api_base_url="http://localhost:9001/v1",
        contextualizer_model="qwen3-ctx",
        prompt_guard_provider="disabled",
        no_context_refusal_enabled=True,
    )
    redis = FakeRedis()
    await redis.set(ARQ_HEALTH_CHECK_KEY, "j_complete=1")
    app = _build_test_app(settings, LocalStorageService(tmp_path), redis)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res_models = await client.get("/api/v1/settings/models")
        assert res_models.status_code == 200
        body = res_models.json()
        assert body["llm_default_model"] == "qwen3:8b"
        assert body["llm_api_base_url"] == "http://localhost:8080/v1"
        assert "qwen3:14b" in body["llm_available_models"]
        assert body["no_context_refusal_enabled"] is True
        assert body["query_rewriter_provider"] == "openai_compatible"
        assert body["contextualizer_provider"] == "openai_compatible"

        res_health = await client.get("/api/v1/health")
        assert res_health.status_code == 200
        health = res_health.json()
        assert health["status"] == "healthy"
        assert health["arq_worker"]["status"] == "healthy"
        assert health["arq_worker"]["details"]["active_workers"] == 1
        assert health["llm"]["status"] == "healthy"
        assert health["redis"]["details"]["role"] == "arq_queue_and_progress"

        # Without ARQ health key, worker & overall status degrade
        await redis.delete(ARQ_HEALTH_CHECK_KEY)
        res_degraded = await client.get("/api/v1/health")
        degraded = res_degraded.json()
        assert degraded["arq_worker"]["status"] == "degraded"
        assert degraded["status"] == "degraded"

        res_clear = await client.post("/api/v1/health/cache/clear")
        assert res_clear.status_code == 404


async def test_admin_api_key_protects_management_routes(tmp_path) -> None:
    settings = Settings(admin_api_key="super-secret-admin")
    app = _build_test_app(settings, LocalStorageService(tmp_path), FakeRedis())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/collections")).status_code == 401
        assert (await client.get("/api/v1/api-keys")).status_code == 401
        assert (await client.get("/api/v1/settings/models")).status_code == 401

        assert (
            await client.get(
                "/api/v1/settings/models",
                headers={"X-Admin-Key": "super-secret-admin"},
            )
        ).status_code == 200
        assert (
            await client.get(
                "/api/v1/settings/models",
                headers={"Authorization": "Bearer super-secret-admin"},
            )
        ).status_code == 200
        # Health stays open for container probes
        assert (await client.get("/api/v1/health")).status_code == 200


async def test_upload_rejects_non_pdf_file(tmp_path) -> None:
    settings = Settings()
    app = _build_test_app(settings, LocalStorageService(tmp_path), FakeRedis())
    col_id = uuid4()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            f"/api/v1/collections/{col_id}/documents/upload",
            files={"file": ("notes.txt", b"hello world", "text/plain")},
        )
        assert res.status_code == 422
        assert "pdf" in res.json()["detail"].lower()


def test_reranker_provider_rejects_removed_local_value() -> None:
    with pytest.raises(PydanticValidationError):
        Settings(reranker_provider="local")
