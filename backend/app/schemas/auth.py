"""Pydantic v2 schemas for JWT authentication and checkbox-permission user management."""

import re
from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.core.config import MIN_PASSWORD_LENGTH
from app.core.security import ALL_PERMISSIONS_SET, normalize_permissions

_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")


def _validate_username(value: str) -> str:
    cleaned = value.strip().lower()
    if not _USERNAME_RE.match(cleaned):
        raise ValueError(
            "Username must be 3-64 characters using lowercase letters, numbers, '.', '_', or '-'."
        )
    return cleaned


def _validate_permissions(values: list[str]) -> list[str]:
    unknown = sorted({v.strip() for v in values if v.strip() not in ALL_PERMISSIONS_SET})
    if unknown:
        raise ValueError(f"Unknown permission(s): {', '.join(unknown)}")
    return normalize_permissions(values)


class UserResponse(BaseModel):
    """Public representation of an admin portal user account."""

    id: UUID
    username: str
    permissions: list[str]
    is_active: bool
    last_login_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class CurrentUserResponse(BaseModel):
    """Authenticated principal details returned to the frontend."""

    id: UUID | None = None
    username: str
    permissions: list[str]
    is_virtual_admin: bool = False


class AuthStatusResponse(BaseModel):
    """Bootstrap status indicating whether JWT auth or first-run setup is active."""

    auth_enabled: bool
    needs_setup: bool
    authenticated: bool
    user: CurrentUserResponse | None = None


class SetupAdminRequest(BaseModel):
    """Payload to create the initial super-admin account on first run."""

    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=128)

    @field_validator("username")
    @classmethod
    def check_username(cls, value: str) -> str:
        return _validate_username(value)


class LoginRequest(BaseModel):
    """Username/password login credentials."""

    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class ChangePasswordRequest(BaseModel):
    """Self-service password change request."""

    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=128)


class UserCreateRequest(BaseModel):
    """Payload to create a new admin portal user with checkbox permissions."""

    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=128)
    permissions: list[str] = Field(default_factory=list)
    is_active: bool = True

    @field_validator("username")
    @classmethod
    def check_username(cls, value: str) -> str:
        return _validate_username(value)

    @field_validator("permissions")
    @classmethod
    def check_permissions(cls, values: list[str]) -> list[str]:
        return _validate_permissions(values)


class UserUpdateRequest(BaseModel):
    """Payload to update an existing user's password, permissions, or active state."""

    password: str | None = Field(default=None, min_length=MIN_PASSWORD_LENGTH, max_length=128)
    permissions: list[str] | None = None
    is_active: bool | None = None

    @field_validator("permissions")
    @classmethod
    def check_permissions(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        return _validate_permissions(values)
