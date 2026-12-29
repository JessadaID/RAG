"""Authentication and User Management service with Redis brute-force protection."""

import logging
from datetime import UTC, datetime
from uuid import UUID

from redis.asyncio import Redis
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AUTH_LOGIN_LOCKOUT_SECONDS, AUTH_LOGIN_MAX_ATTEMPTS
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    RateLimitError,
    UnauthorizedError,
    ValidationError,
)
from app.core.security import (
    ALL_PERMISSIONS,
    hash_password,
    normalize_permissions,
    verify_dummy_password,
    verify_password,
)
from app.models.user import User
from app.schemas.auth import (
    ChangePasswordRequest,
    SetupAdminRequest,
    UserCreateRequest,
    UserUpdateRequest,
)

logger = logging.getLogger(__name__)


def _login_fail_key(username: str, client_ip: str) -> str:
    safe_ip = (client_ip or "unknown").strip() or "unknown"
    return f"rag:auth:fail:{username}:{safe_ip}"


def _is_active_user_admin(user: User) -> bool:
    return bool(user.is_active) and "users:manage" in (user.permissions_json or [])


class AuthService:
    """Service managing first-run setup, JWT login throttling, and user CRUD."""

    async def has_any_users(self, session: AsyncSession) -> bool:
        """Return True if at least one user account exists."""
        count = await session.scalar(select(func.count(User.id)))
        return int(count or 0) > 0

    async def setup_first_admin(
        self, session: AsyncSession, payload: SetupAdminRequest
    ) -> User:
        """Create the initial super-admin account once when the users table is empty."""
        if await self.has_any_users(session):
            raise ConflictError("Initial admin account has already been configured.")

        user = User(
            username=payload.username,
            password_hash=hash_password(payload.password),
            permissions_json=list(ALL_PERMISSIONS),
            is_active=True,
            last_login_at=datetime.now(UTC),
        )
        session.add(user)
        try:
            await session.commit()
        except IntegrityError as exc:
            await session.rollback()
            raise ConflictError("Initial admin account has already been configured.") from exc
        await session.refresh(user)
        return user

    async def _check_rate_limit(self, redis: Redis | None, key: str) -> None:
        if redis is None:
            return
        try:
            raw_count = await redis.get(key)
            if raw_count is not None and int(raw_count) >= AUTH_LOGIN_MAX_ATTEMPTS:
                raise RateLimitError(
                    "Too many failed login attempts. Please try again in a few minutes."
                )
        except RateLimitError:
            raise
        except Exception as exc:
            logger.warning("Redis login rate-limit check failed open: %s", exc)

    async def _record_login_failure(self, redis: Redis | None, key: str) -> None:
        if redis is None:
            return
        try:
            count = await redis.incr(key)
            if count == 1:
                await redis.expire(key, AUTH_LOGIN_LOCKOUT_SECONDS)
        except Exception as exc:
            logger.warning("Redis login failure counter update failed open: %s", exc)

    async def _clear_login_failures(self, redis: Redis | None, key: str) -> None:
        if redis is None:
            return
        try:
            await redis.delete(key)
        except Exception as exc:
            logger.warning("Redis login failure counter clear failed open: %s", exc)

    async def authenticate_user(
        self,
        session: AsyncSession,
        redis: Redis | None,
        username: str,
        password: str,
        client_ip: str,
    ) -> User:
        """Authenticate credentials with Redis brute-force throttling and timing guard."""
        clean_username = username.strip().lower()
        fail_key = _login_fail_key(clean_username, client_ip)
        await self._check_rate_limit(redis, fail_key)

        user = await session.scalar(select(User).where(User.username == clean_username))
        if user is None:
            verify_dummy_password(password)
            await self._record_login_failure(redis, fail_key)
            raise UnauthorizedError("Invalid username or password.")

        if not verify_password(password, user.password_hash):
            await self._record_login_failure(redis, fail_key)
            raise UnauthorizedError("Invalid username or password.")

        if not user.is_active:
            raise ForbiddenError("This account has been disabled.")

        await self._clear_login_failures(redis, fail_key)
        user.last_login_at = datetime.now(UTC)
        await session.commit()
        await session.refresh(user)
        return user

    async def change_password(
        self,
        session: AsyncSession,
        user_id: UUID,
        payload: ChangePasswordRequest,
    ) -> None:
        """Allow an authenticated user to change their own password."""
        user = await session.get(User, user_id)
        if not isinstance(user, User):
            raise NotFoundError("User account not found.")
        if not verify_password(payload.current_password, user.password_hash):
            raise UnauthorizedError("Current password is incorrect.")
        user.password_hash = hash_password(payload.new_password)
        await session.commit()

    async def list_users(self, session: AsyncSession) -> list[User]:
        """Return all users ordered by creation time."""
        result = await session.execute(select(User).order_by(User.created_at.asc()))
        return list(result.scalars().all())

    async def create_user(self, session: AsyncSession, payload: UserCreateRequest) -> User:
        """Create a new user account with validated checkbox permissions."""
        existing = await session.scalar(select(User).where(User.username == payload.username))
        if existing is not None:
            raise ConflictError(f"Username '{payload.username}' already exists.")

        user = User(
            username=payload.username,
            password_hash=hash_password(payload.password),
            permissions_json=normalize_permissions(payload.permissions),
            is_active=payload.is_active,
        )
        session.add(user)
        try:
            await session.commit()
        except IntegrityError as exc:
            await session.rollback()
            raise ConflictError(f"Username '{payload.username}' already exists.") from exc
        await session.refresh(user)
        return user

    async def _count_other_active_admins(self, session: AsyncSession, exclude_id: UUID) -> int:
        users = await self.list_users(session)
        return sum(1 for u in users if u.id != exclude_id and _is_active_user_admin(u))

    async def update_user(
        self,
        session: AsyncSession,
        actor_id: UUID | None,
        target_id: UUID,
        payload: UserUpdateRequest,
    ) -> User:
        """Update a user's password, permissions, or active state with lockout guardrails."""
        user = await session.get(User, target_id)
        if not isinstance(user, User):
            raise NotFoundError("User account not found.")

        next_active = user.is_active if payload.is_active is None else payload.is_active
        next_permissions = (
            normalize_permissions(user.permissions_json or [])
            if payload.permissions is None
            else normalize_permissions(payload.permissions)
        )

        if actor_id is not None and actor_id == user.id:
            if not next_active:
                raise ValidationError("You cannot deactivate your own account.")
            if "users:manage" not in next_permissions:
                raise ValidationError(
                    "You cannot remove 'users:manage' permission from your own account."
                )

        if _is_active_user_admin(user) and (
            not next_active or "users:manage" not in next_permissions
        ):
            others = await self._count_other_active_admins(session, user.id)
            if others == 0:
                raise ValidationError("Cannot remove the last active user administrator.")

        if payload.password is not None:
            user.password_hash = hash_password(payload.password)
        user.permissions_json = next_permissions
        user.is_active = next_active
        await session.commit()
        await session.refresh(user)
        return user

    async def delete_user(
        self,
        session: AsyncSession,
        actor_id: UUID | None,
        target_id: UUID,
    ) -> None:
        """Delete a user account while preventing self-delete or last-admin lockout."""
        user = await session.get(User, target_id)
        if not isinstance(user, User):
            raise NotFoundError("User account not found.")

        if actor_id is not None and actor_id == user.id:
            raise ValidationError("You cannot delete your own account.")

        if _is_active_user_admin(user):
            others = await self._count_other_active_admins(session, user.id)
            if others == 0:
                raise ValidationError("Cannot delete the last active user administrator.")

        await session.delete(user)
        await session.commit()
