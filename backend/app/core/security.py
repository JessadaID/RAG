"""Password hashing (scrypt), JWT token helpers, and permission constants."""

import base64
import hashlib
import hmac
import secrets
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import jwt

from app.core.config import Settings
from app.core.exceptions import UnauthorizedError

AUTH_COOKIE_NAME = "rag_access_token"
JWT_ALGORITHM = "HS256"

ALL_PERMISSIONS: tuple[str, ...] = (
    "dashboard:view",
    "chat:use",
    "kb:manage",
    "api_keys:manage",
    "settings:manage",
    "health:view",
    "users:manage",
)
ALL_PERMISSIONS_SET: frozenset[str] = frozenset(ALL_PERMISSIONS)

_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SALT_BYTES = 16


def hash_password(password: str) -> str:
    """Hash a plaintext password using stdlib scrypt with a random 16-byte salt."""
    salt = secrets.token_bytes(_SALT_BYTES)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    salt_b64 = base64.b64encode(salt).decode("ascii")
    dk_b64 = base64.b64encode(derived).decode("ascii")
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${salt_b64}${dk_b64}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored scrypt hash in constant time."""
    parts = stored_hash.split("$")
    if len(parts) != 6 or parts[0] != "scrypt":
        return False
    try:
        n = int(parts[1])
        r = int(parts[2])
        p = int(parts[3])
        salt = base64.b64decode(parts[4].encode("ascii"), validate=True)
        expected = base64.b64decode(parts[5].encode("ascii"), validate=True)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            dklen=len(expected),
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


# Precomputed hash so unknown-username lookups match wrong-password scrypt timing.
_DUMMY_PASSWORD_HASH = hash_password("dummy-timing-guard-password")


def verify_dummy_password(password: str) -> None:
    """Run a dummy scrypt check to prevent timing-based username enumeration."""
    verify_password(password, _DUMMY_PASSWORD_HASH)


def normalize_permissions(permissions: Iterable[str]) -> list[str]:
    """Return deduplicated known permissions in canonical ALL_PERMISSIONS order."""
    selected = {p.strip() for p in permissions if isinstance(p, str)}
    return [perm for perm in ALL_PERMISSIONS if perm in selected]


def create_access_token(user_id: UUID, username: str, settings: Settings) -> str:
    """Sign a short-lived HS256 JWT access token for an authenticated user."""
    secret = settings.jwt_secret_key.strip()
    if not secret:
        raise ValueError("JWT_SECRET_KEY must be configured before issuing tokens.")
    now = datetime.now(UTC)
    expire = now + timedelta(minutes=settings.jwt_access_token_expire_minutes)
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "username": username,
        "iat": now,
        "exp": expire,
    }
    return jwt.encode(payload, secret, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str, settings: Settings) -> dict[str, Any]:
    """Decode and validate an HS256 JWT access token."""
    secret = settings.jwt_secret_key.strip()
    if not secret:
        raise UnauthorizedError("JWT authentication is not enabled.")
    try:
        payload = jwt.decode(
            token,
            secret,
            algorithms=[JWT_ALGORITHM],
            options={"require": ["sub", "exp"]},
        )
        UUID(str(payload["sub"]))
    except (jwt.PyJWTError, ValueError, TypeError) as exc:
        raise UnauthorizedError("Invalid or expired authentication token.") from exc
    return payload
