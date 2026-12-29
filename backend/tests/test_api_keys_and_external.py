"""Tests for API Key Management and External Integration RAG API."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.deps import get_api_key_service, get_app_settings, get_chat_service, get_db
from app.api.v1.router import api_router
from app.core.config import Settings
from app.core.exceptions import (
    ForbiddenError,
    UnauthorizedError,
    register_exception_handlers,
)
from app.models import ApiKey, Collection, QueryUsageLog
from app.providers.base import LLMStreamChunk
from app.schemas.api_key import ApiKeyCreate, ExternalQueryRequest
from app.services.api_keys import (
    ApiKeyService,
    build_curl_snippet,
    build_env_snippet,
    generate_api_token,
    hash_api_token,
)
from app.services.chat import ChatService
from app.services.retrieval import RetrievedParent


def test_token_generation_hashing_and_snippets() -> None:
    raw, prefix, digest = generate_api_token()
    assert raw.startswith("rag_sk_")
    assert raw.startswith(prefix)
    assert hash_api_token(raw) == digest
    assert len(digest) == 64

    env_text = build_env_snippet("https://rag.company.local", raw, "hr-policy")
    assert f"RAG_API_TOKEN={raw}" in env_text
    assert "RAG_API_BASE_URL=https://rag.company.local/api/v1/external" in env_text

    curl_text = build_curl_snippet("https://rag.company.local", raw, "hr-policy")
    assert f"Bearer {raw}" in curl_text
    assert "employee_id" in curl_text
    assert "branch" in curl_text


class _FakeKeySession:
    def __init__(
        self,
        key: ApiKey | None,
        collections: list[Collection],
        sessions: dict[UUID, object] | None = None,
    ) -> None:
        self.key = key
        self.collections = {c.id: c for c in collections}
        self.sessions = sessions or {}
        self.added: list[object] = []

    async def get(self, model: object, ident: UUID) -> object | None:
        if model is Collection:
            return self.collections.get(ident)
        if model is ApiKey and self.key and self.key.id == ident:
            return self.key
        return self.sessions.get(ident)

    async def scalar(self, stmt: object) -> object | None:
        _ = stmt
        return self.key

    def add(self, obj: object) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = uuid4()  # type: ignore[attr-defined]
        self.added.append(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: object) -> None:
        now = datetime.now(UTC)
        if getattr(obj, "created_at", None) is None:
            obj.created_at = now  # type: ignore[attr-defined]
        if getattr(obj, "updated_at", None) is None:
            obj.updated_at = now  # type: ignore[attr-defined]

    async def execute(self, stmt: object) -> SimpleNamespace:
        sql = str(stmt)
        if "query_usage_logs" in sql:
            return SimpleNamespace(
                one=lambda: (7, 420),
                all=lambda: [],
            )
        rows = [(c, 2) for c in self.collections.values()]
        return SimpleNamespace(all=lambda: rows, scalars=lambda: SimpleNamespace(all=lambda: []))


async def test_api_key_verify_states_and_collection_scope() -> None:
    raw, prefix, digest = generate_api_token()
    allowed_col = uuid4()
    other_col = uuid4()
    active_key = ApiKey(
        id=uuid4(),
        name="CRM",
        system_name="CRM",
        token_prefix=prefix,
        token_hash=digest,
        allowed_collection_ids=[str(allowed_col)],
        is_active=True,
    )
    service = ApiKeyService()

    verified = await service.verify_token(_FakeKeySession(active_key, []), raw)  # type: ignore[arg-type]
    assert verified.id == active_key.id

    service.check_collection_access(active_key, allowed_col)
    with pytest.raises(ForbiddenError):
        service.check_collection_access(active_key, other_col)

    with pytest.raises(UnauthorizedError):
        await service.verify_token(_FakeKeySession(None, []), raw)  # type: ignore[arg-type]

    inactive_key = ApiKey(
        id=uuid4(),
        name="Off",
        system_name="CRM",
        token_prefix=prefix,
        token_hash=digest,
        is_active=False,
    )
    with pytest.raises(UnauthorizedError):
        await service.verify_token(_FakeKeySession(inactive_key, []), raw)  # type: ignore[arg-type]

    expired_key = ApiKey(
        id=uuid4(),
        name="Old",
        system_name="CRM",
        token_prefix=prefix,
        token_hash=digest,
        is_active=True,
        expires_at=datetime.now(UTC) - timedelta(minutes=5),
    )
    with pytest.raises(UnauthorizedError):
        await service.verify_token(_FakeKeySession(expired_key, []), raw)  # type: ignore[arg-type]


async def test_external_api_auth_validation_and_query_logs() -> None:
    raw, prefix, digest = generate_api_token()
    col_allowed = Collection(
        id=uuid4(),
        tenant_id="default",
        slug="hr",
        name="HR",
        description="HR docs",
        settings_json={},
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    col_denied = Collection(
        id=uuid4(),
        tenant_id="default",
        slug="finance",
        name="Finance",
        description="Finance docs",
        settings_json={},
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    api_key = ApiKey(
        id=uuid4(),
        name="CRM Key",
        system_name="CRM",
        token_prefix=prefix,
        token_hash=digest,
        allowed_collection_ids=[str(col_allowed.id)],
        is_active=True,
    )
    fake_db = _FakeKeySession(api_key, [col_allowed, col_denied])

    class _FakeLLM:
        async def stream_chat(self, messages, model=None, temperature=0.2, max_tokens=2048):
            _ = (messages, model, temperature, max_tokens)
            yield LLMStreamChunk(delta="ตอบจากเอกสาร [1]")
            yield LLMStreamChunk(
                finish_reason="stop",
                usage={"prompt_tokens": 100, "completion_tokens": 25, "total_tokens": 125},
            )

        async def health_check(self):
            return {"status": "healthy"}

    class _FakeRetrieval:
        async def search(self, session, collection_id, query, **kwargs):
            _ = (session, collection_id, query, kwargs)
            return [
                RetrievedParent(
                    parent_id=uuid4(),
                    document_id=uuid4(),
                    filename="hr.pdf",
                    page_number=1,
                    page_end=1,
                    heading_path="การลา",
                    snippet="ลาป่วย 30 วัน",
                    parent_content="พนักงานลาป่วยได้ 30 วันต่อปี",
                    score=0.91,
                )
            ]

    chat_service = ChatService(Settings(), _FakeLLM(), _FakeRetrieval())  # type: ignore[arg-type]

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(api_router)

    async def override_db() -> AsyncIterator[_FakeKeySession]:
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_app_settings] = lambda: Settings()
    app.dependency_overrides[get_api_key_service] = lambda: ApiKeyService()
    app.dependency_overrides[get_chat_service] = lambda: chat_service

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Missing token -> 401
        res_unauth = await client.post(
            "/api/v1/external/query",
            json={"question": "สวัสดี", "employee_id": "E01", "branch": "BKK"},
        )
        assert res_unauth.status_code == 401

        headers = {"Authorization": f"Bearer {raw}"}

        # 2. Collections endpoint enforces allowlist
        res_cols = await client.get("/api/v1/external/collections", headers=headers)
        assert res_cols.status_code == 200
        assert [c["slug"] for c in res_cols.json()] == ["hr"]

        # 3. Missing employee_id or branch -> 422
        res_missing = await client.post(
            "/api/v1/external/query",
            headers=headers,
            json={"question": "สวัสดี", "employee_id": "E01"},
        )
        assert res_missing.status_code == 422

        res_missing_emp = await client.post(
            "/api/v1/external/query",
            headers=headers,
            json={"question": "สวัสดี", "branch": "BKK"},
        )
        assert res_missing_emp.status_code == 422

        # 4. Forbidden collection -> 403
        res_forbid = await client.post(
            "/api/v1/external/query",
            headers=headers,
            json={
                "collection_id": str(col_denied.id),
                "question": "งบการเงิน",
                "employee_id": "E01",
                "branch": "BKK",
            },
        )
        assert res_forbid.status_code == 403

        # 5. Valid query with employee_id & branch via headers -> 200 JSON + UsageLog
        res_ok = await client.post(
            "/api/v1/external/query",
            headers={**headers, "X-Employee-Id": "EMP009", "X-Branch": "CNX-01"},
            json={"collection_id": str(col_allowed.id), "question": "ลาป่วยได้กี่วัน"},
        )
        assert res_ok.status_code == 200
        body = res_ok.json()
        assert body["answer"] == "ตอบจากเอกสาร [1]"
        assert body["employee_id"] == "EMP009"
        assert body["branch"] == "CNX-01"
        assert body["system_name"] == "CRM"
        assert body["token_usage"]["total_tokens"] == 125

        logs = [o for o in fake_db.added if isinstance(o, QueryUsageLog)]
        assert len(logs) == 1
        assert logs[0].source == "external_api"
        assert logs[0].employee_id == "EMP009"
        assert logs[0].branch == "CNX-01"
        assert logs[0].total_tokens == 125

        # 6. SSE stream endpoint -> 200 text/event-stream
        res_stream = await client.post(
            "/api/v1/external/query/stream",
            headers={**headers, "X-Employee-Id": "EMP009", "X-Branch": "CNX-01"},
            json={"collection_id": str(col_allowed.id), "question": "ลาป่วยได้กี่วัน"},
        )
        assert res_stream.status_code == 200
        assert "event: meta" in res_stream.text
        assert "event: done" in res_stream.text
        assert len([o for o in fake_db.added if isinstance(o, QueryUsageLog)]) == 2

    # 7. Service create_key returns one-time plaintext token
    created = await ApiKeyService().create_key(
        fake_db,  # type: ignore[arg-type]
        ApiKeyCreate(name="HR Bot", system_name="LINE OA"),
        public_base_url="http://localhost:8000",
    )
    assert created.token.startswith("rag_sk_")
    assert "RAG_API_TOKEN=" in created.env_snippet
    assert ExternalQueryRequest(question="q").history == []

    # 8. External session_id from another collection -> 403 on both JSON and SSE
    from app.models import ChatSession
    from app.schemas.api_key import ApiKeyUpdate

    foreign_session = ChatSession(
        id=uuid4(),
        collection_id=col_denied.id,
        title="Secret Finance Chat",
        model="qwen3:8b",
    )
    fake_db.sessions[foreign_session.id] = foreign_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for path in ("/api/v1/external/query", "/api/v1/external/query/stream"):
            res_cross = await client.post(
                path,
                headers={**headers, "X-Employee-Id": "EMP009", "X-Branch": "CNX-01"},
                json={
                    "collection_id": str(col_allowed.id),
                    "session_id": str(foreign_session.id),
                    "question": "สวัสดี",
                },
            )
            assert res_cross.status_code == 403

    # 9. update_key preserves request_count and total_tokens
    updated = await ApiKeyService().update_key(
        fake_db,  # type: ignore[arg-type]
        api_key.id,
        ApiKeyUpdate(is_active=False),
    )
    assert updated.is_active is False
    assert updated.request_count == 7
    assert updated.total_tokens == 420
