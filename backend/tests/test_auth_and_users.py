"""Tests for scrypt hashing, JWT tokens, first-run setup, login throttle, and RBAC matrix."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import jwt
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.sql import Select

from app.api.deps import (
    get_analytics_service,
    get_api_key_service,
    get_app_settings,
    get_arq_pool,
    get_db,
    get_redis,
    get_storage,
)
from app.api.v1.router import api_router
from app.core.config import AUTH_LOGIN_MAX_ATTEMPTS, Settings
from app.core.exceptions import UnauthorizedError, register_exception_handlers
from app.core.security import (
    ALL_PERMISSIONS,
    AUTH_COOKIE_NAME,
    JWT_ALGORITHM,
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)
from app.core.storage import LocalStorageService
from app.models.collection import Collection
from app.models.document import Document
from app.models.user import User
from app.services.runtime_settings import invalidate_runtime_settings_cache
from tests.conftest import FakeRedis


class _FakeResult:
    def __init__(self, items: list[object]) -> None:
        self._items = items

    def scalars(self) -> "_FakeResult":
        return self

    def all(self) -> list[object]:
        return list(self._items)


class _FakeAuthSession:
    """In-memory async session stub covering User, Collection, and Document operations."""

    def __init__(self) -> None:
        self.users: dict[UUID, User] = {}
        self.collections: dict[UUID, Collection] = {}
        self.documents: dict[UUID, Document] = {}

    def add(self, obj: object) -> None:
        now = datetime.now(UTC)
        if isinstance(obj, User):
            if obj.id is None:
                obj.id = uuid4()
            obj.created_at = obj.created_at or now
            obj.updated_at = obj.updated_at or now
            self.users[obj.id] = obj
        elif isinstance(obj, Collection):
            if obj.id is None:
                obj.id = uuid4()
            obj.created_at = obj.created_at or now
            obj.updated_at = obj.updated_at or now
            self.collections[obj.id] = obj

    async def commit(self) -> None:
        now = datetime.now(UTC)
        for user in self.users.values():
            user.updated_at = now

    async def rollback(self) -> None:
        return None

    async def refresh(self, obj: object) -> None:
        _ = obj

    async def delete(self, obj: object) -> None:
        if isinstance(obj, User):
            self.users.pop(obj.id, None)
        elif isinstance(obj, Collection):
            self.collections.pop(obj.id, None)

    async def get(self, model: object, ident: object) -> object | None:
        if model is User:
            return self.users.get(ident)  # type: ignore[arg-type]
        if model is Collection:
            return self.collections.get(ident)  # type: ignore[arg-type]
        if model is Document:
            return self.documents.get(ident)  # type: ignore[arg-type]
        return None

    async def scalar(self, stmt: Select[object]) -> object | None:
        sql = str(stmt).lower()
        params = stmt.compile().params
        if "count(" in sql and "from users" in sql:
            return len(self.users)
        if "count(" in sql and "from documents" in sql:
            return 0
        if "from users" in sql and "username" in sql:
            target = next(iter(params.values()), None)
            for user in self.users.values():
                if user.username == target:
                    return user
            return None
        if "from collections" in sql and "slug" in sql:
            target = next(iter(params.values()), None)
            for col in self.collections.values():
                if col.slug == target:
                    return col
            return None
        return None

    async def execute(self, stmt: Select[object]) -> _FakeResult:
        sql = str(stmt).lower()
        if "from users" in sql:
            ordered = sorted(self.users.values(), key=lambda u: u.created_at)
            return _FakeResult(list(ordered))
        if "from collections" in sql:
            rows = [(col, 0) for col in self.collections.values()]
            return _FakeResult(rows)
        if "from chat_sessions" in sql:
            return _FakeResult([])
        return _FakeResult([])


def _build_auth_test_app(
    settings: Settings,
    db_session: _FakeAuthSession,
    redis: FakeRedis,
    storage: LocalStorageService,
) -> FastAPI:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(api_router)

    async def override_db() -> AsyncIterator[_FakeAuthSession]:
        yield db_session

    class _MockAnalytics:
        async def get_dashboard(self, *args: object, **kwargs: object) -> dict[str, object]:
            _ = (args, kwargs)
            return {
                "date_from": "2026-12-22",
                "date_to": "2026-12-29",
                "summary": {
                    "total_queries": 0,
                    "success_rate": 0.0,
                    "avg_latency_ms": 0.0,
                    "p50_latency_ms": 0.0,
                    "p95_latency_ms": 0.0,
                    "total_tokens": 0,
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                    "guard_blocked_count": 0,
                    "no_context_count": 0,
                    "active_systems": 0,
                    "active_branches": 0,
                    "active_employees": 0,
                },
                "daily_trend": [],
                "by_system": [],
                "top_documents": [],
                "top_questions": [],
                "by_branch": [],
                "by_employee": [],
                "guardrail_breakdown": {
                    "guard_blocked_count": 0,
                    "guard_blocked_rate": 0.0,
                    "no_context_count": 0,
                    "no_context_rate": 0.0,
                    "categories": [],
                },
                "knowledge_gaps": [],
                "filter_options": {"systems": [], "branches": [], "collections": []},
            }

    class _MockApiKeys:
        async def list_keys(self, *args: object, **kwargs: object) -> list[object]:
            _ = (args, kwargs)
            return []

    class _MockArq:
        async def enqueue_job(self, *args: object, **kwargs: object) -> SimpleNamespace:
            _ = (args, kwargs)
            return SimpleNamespace(job_id="arq-1")

    app.dependency_overrides[get_app_settings] = lambda: settings
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_redis] = lambda: redis
    app.dependency_overrides[get_storage] = lambda: storage
    app.dependency_overrides[get_arq_pool] = lambda: _MockArq()
    app.dependency_overrides[get_analytics_service] = lambda: _MockAnalytics()
    app.dependency_overrides[get_api_key_service] = lambda: _MockApiKeys()
    return app


def test_scrypt_password_hashing_and_verification() -> None:
    hashed_a = hash_password("StrongPass123!")
    hashed_b = hash_password("StrongPass123!")
    assert hashed_a.startswith("scrypt$")
    assert hashed_a != hashed_b
    assert verify_password("StrongPass123!", hashed_a) is True
    assert verify_password("WrongPass123!", hashed_a) is False
    assert verify_password("StrongPass123!", "malformed-hash") is False


def test_jwt_create_decode_expire_and_tamper() -> None:
    settings = Settings(jwt_secret_key="a" * 64, jwt_access_token_expire_minutes=60)
    user_id = uuid4()
    token = create_access_token(user_id, "admin", settings)
    payload = decode_access_token(token, settings)
    assert payload["sub"] == str(user_id)
    assert payload["username"] == "admin"

    # Tampered signature rejected
    wrong_secret = Settings(jwt_secret_key="b" * 64)
    with pytest.raises(UnauthorizedError):
        decode_access_token(token, wrong_secret)

    # Expired token rejected
    expired_token = jwt.encode(
        {
            "sub": str(user_id),
            "username": "admin",
            "exp": datetime.now(UTC) - timedelta(minutes=1),
        },
        settings.jwt_secret_key,
        algorithm=JWT_ALGORITHM,
    )
    with pytest.raises(UnauthorizedError):
        decode_access_token(expired_token, settings)


async def test_first_run_setup_login_throttle_and_password_change(tmp_path) -> None:
    invalidate_runtime_settings_cache()
    settings = Settings(jwt_secret_key="s" * 64, jwt_cookie_secure=False)
    db = _FakeAuthSession()
    redis = FakeRedis()
    app = _build_auth_test_app(settings, db, redis, LocalStorageService(tmp_path))

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        status_res = await client.get("/api/v1/auth/status")
        assert status_res.status_code == 200
        assert status_res.json() == {
            "auth_enabled": True,
            "needs_setup": True,
            "authenticated": False,
            "user": None,
        }

        setup_res = await client.post(
            "/api/v1/auth/setup",
            json={"username": "Admin", "password": "InitialPassword123"},
        )
        assert setup_res.status_code == 201
        assert AUTH_COOKIE_NAME in setup_res.cookies
        assert "httponly" in setup_res.headers["set-cookie"].lower()
        assert setup_res.json()["username"] == "admin"
        assert set(setup_res.json()["permissions"]) == set(ALL_PERMISSIONS)

        # Second setup must be rejected permanently
        dup_setup = await client.post(
            "/api/v1/auth/setup",
            json={"username": "other", "password": "AnotherPassword123"},
        )
        assert dup_setup.status_code == 409

        # Change password checks current password first
        bad_cp = await client.post(
            "/api/v1/auth/change-password",
            json={"current_password": "wrong", "new_password": "NewPassword456"},
        )
        assert bad_cp.status_code == 401

        good_cp = await client.post(
            "/api/v1/auth/change-password",
            json={"current_password": "InitialPassword123", "new_password": "NewPassword456"},
        )
        assert good_cp.status_code == 204

        # Logout clears cookie
        logout_res = await client.post("/api/v1/auth/logout")
        assert logout_res.status_code == 204
        assert (await client.get("/api/v1/auth/me")).status_code == 401

        # Brute-force throttle after AUTH_LOGIN_MAX_ATTEMPTS failed attempts
        for _ in range(AUTH_LOGIN_MAX_ATTEMPTS):
            bad_login = await client.post(
                "/api/v1/auth/login",
                json={"username": "admin", "password": "wrong-password"},
            )
            assert bad_login.status_code == 401

        locked = await client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "NewPassword456"},
        )
        assert locked.status_code == 429

        # Reset throttle key and verify login works with new password
        redis.store.clear()
        ok_login = await client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "NewPassword456"},
        )
        assert ok_login.status_code == 200
        assert (await client.get("/api/v1/auth/me")).status_code == 200


async def test_permission_matrix_live_revocation_and_lockout_guardrails(tmp_path) -> None:
    invalidate_runtime_settings_cache()
    settings = Settings(jwt_secret_key="k" * 64)
    db = _FakeAuthSession()
    redis = FakeRedis()
    storage = LocalStorageService(tmp_path)

    col = Collection(
        id=uuid4(),
        tenant_id="default",
        slug="general",
        name="General",
        description="Default",
        settings_json={},
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    db.collections[col.id] = col

    admin_user = User(
        id=uuid4(),
        username="admin",
        password_hash=hash_password("AdminPass123"),
        permissions_json=list(ALL_PERMISSIONS),
        is_active=True,
    )
    viewer_user = User(
        id=uuid4(),
        username="viewer",
        password_hash=hash_password("ViewerPass123"),
        permissions_json=["dashboard:view"],
        is_active=True,
    )
    chat_user = User(
        id=uuid4(),
        username="chatuser",
        password_hash=hash_password("ChatPass123"),
        permissions_json=["chat:use"],
        is_active=True,
    )
    kb_user = User(
        id=uuid4(),
        username="kbmanager",
        password_hash=hash_password("KbPass1234"),
        permissions_json=["kb:manage"],
        is_active=True,
    )
    settings_user = User(
        id=uuid4(),
        username="sysconfig",
        password_hash=hash_password("ConfigPass123"),
        permissions_json=["settings:manage"],
        is_active=True,
    )
    for u in (admin_user, viewer_user, chat_user, kb_user, settings_user):
        db.add(u)

    pdf_dir = tmp_path / str(col.id) / str(uuid4())
    doc_id = UUID(pdf_dir.name)
    pdf_dir.mkdir(parents=True)
    (pdf_dir / "original.pdf").write_bytes(b"%PDF-1.4 dummy")
    db.documents[doc_id] = Document(
        id=doc_id,
        collection_id=col.id,
        filename="sample.pdf",
        sha256_hash="0" * 64,
        file_size_bytes=14,
        status="ready",
        ocr_engine="openthai2.1",
        page_count=1,
        chunk_count=1,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )

    app = _build_auth_test_app(settings, db, redis, storage)

    def auth_header(user: User) -> dict[str, str]:
        return {"Authorization": f"Bearer {create_access_token(user.id, user.username, settings)}"}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Unauthenticated blocked
        assert (await client.get("/api/v1/collections")).status_code == 401
        assert (await client.get("/api/v1/analytics/dashboard")).status_code == 401

        # Viewer: dashboard + collections + models allowed; others forbidden
        vh = auth_header(viewer_user)
        assert (await client.get("/api/v1/analytics/dashboard", headers=vh)).status_code == 200
        assert (await client.get("/api/v1/collections", headers=vh)).status_code == 200
        assert (await client.get("/api/v1/settings/models", headers=vh)).status_code == 200
        assert (
            await client.get(f"/api/v1/collections/{col.id}/sessions", headers=vh)
        ).status_code == 403
        assert (await client.get("/api/v1/api-keys", headers=vh)).status_code == 403
        assert (await client.get("/api/v1/settings/runtime", headers=vh)).status_code == 403
        assert (await client.get("/api/v1/users", headers=vh)).status_code == 403
        assert (
            await client.post(
                f"/api/v1/collections/{col.id}/documents/upload",
                headers=vh,
                files={"file": ("a.pdf", b"%PDF-1.4", "application/pdf")},
            )
        ).status_code == 403

        # Chat user: sessions + download allowed; dashboard/settings/keys/users/upload forbidden
        ch = auth_header(chat_user)
        assert (
            await client.get(f"/api/v1/collections/{col.id}/sessions", headers=ch)
        ).status_code == 200
        assert (
            await client.get(f"/api/v1/documents/{doc_id}/download", headers=ch)
        ).status_code == 200
        assert (await client.get("/api/v1/analytics/dashboard", headers=ch)).status_code == 403
        assert (await client.get("/api/v1/settings/runtime", headers=ch)).status_code == 403
        assert (await client.get("/api/v1/api-keys", headers=ch)).status_code == 403
        assert (await client.get("/api/v1/users", headers=ch)).status_code == 403
        assert (
            await client.post(
                f"/api/v1/collections/{col.id}/documents/upload",
                headers=ch,
                files={"file": ("a.pdf", b"%PDF-1.4", "application/pdf")},
            )
        ).status_code == 403

        # KB manager: create collection + patch allowed; dashboard/settings/keys/users forbidden
        kh = auth_header(kb_user)
        assert (
            await client.post(
                "/api/v1/collections", headers=kh, json={"name": "HR Docs", "slug": "hr-docs"}
            )
        ).status_code == 201
        assert (
            await client.patch(
                f"/api/v1/collections/{col.id}", headers=kh, json={"description": "Updated"}
            )
        ).status_code == 200
        assert (await client.get("/api/v1/analytics/dashboard", headers=kh)).status_code == 403
        assert (await client.get("/api/v1/settings/runtime", headers=kh)).status_code == 403
        assert (await client.get("/api/v1/api-keys", headers=kh)).status_code == 403
        assert (await client.get("/api/v1/users", headers=kh)).status_code == 403

        # Settings manager: runtime settings + collection patch allowed; others forbidden
        sh = auth_header(settings_user)
        assert (await client.get("/api/v1/settings/runtime", headers=sh)).status_code == 200
        assert (
            await client.patch(
                f"/api/v1/collections/{col.id}", headers=sh, json={"description": "By Settings"}
            )
        ).status_code == 200
        assert (await client.get("/api/v1/users", headers=sh)).status_code == 403
        assert (await client.get("/api/v1/api-keys", headers=sh)).status_code == 403
        assert (await client.get("/api/v1/analytics/dashboard", headers=sh)).status_code == 403

        # jwt_secret_key cannot be overridden via runtime settings API
        assert (
            await client.patch(
                "/api/v1/settings/runtime",
                headers=sh,
                json={"jwt_secret_key": "hacked-secret"},
            )
        ).status_code == 422

        # Live permission revocation & disable take effect immediately with same JWT
        ah = auth_header(admin_user)
        revoke_res = await client.patch(
            f"/api/v1/users/{viewer_user.id}",
            headers=ah,
            json={"permissions": []},
        )
        assert revoke_res.status_code == 200
        assert (await client.get("/api/v1/analytics/dashboard", headers=vh)).status_code == 403

        disable_res = await client.patch(
            f"/api/v1/users/{chat_user.id}",
            headers=ah,
            json={"is_active": False},
        )
        assert disable_res.status_code == 200
        assert (
            await client.get(f"/api/v1/collections/{col.id}/sessions", headers=ch)
        ).status_code == 403

        # Admin lockout guardrails: cannot deactivate self, remove users:manage, or delete self
        assert (
            await client.patch(
                f"/api/v1/users/{admin_user.id}", headers=ah, json={"is_active": False}
            )
        ).status_code == 422
        assert (
            await client.patch(
                f"/api/v1/users/{admin_user.id}",
                headers=ah,
                json={"permissions": ["dashboard:view"]},
            )
        ).status_code == 422
        assert (
            await client.delete(f"/api/v1/users/{admin_user.id}", headers=ah)
        ).status_code == 422
