"""Authentication endpoints (status, first-run setup, login, logout, me, password)."""

import hmac

from fastapi import APIRouter, Depends, Header, Request, Response, status
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    AuthPrincipal,
    get_app_settings,
    get_auth_service,
    get_current_principal,
    get_db,
    get_redis,
)
from app.core.config import Settings
from app.core.exceptions import ForbiddenError, UnauthorizedError, ValidationError
from app.core.security import (
    AUTH_COOKIE_NAME,
    create_access_token,
    normalize_permissions,
)
from app.models.user import User
from app.schemas.auth import (
    AuthStatusResponse,
    ChangePasswordRequest,
    CurrentUserResponse,
    LoginRequest,
    SetupAdminRequest,
)
from app.services.auth import AuthService

router = APIRouter(prefix="/auth", tags=["Auth"])


def _set_auth_cookie(response: Response, token: str, settings: Settings) -> None:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.jwt_cookie_secure,
        max_age=settings.jwt_access_token_expire_minutes * 60,
        path="/",
    )


def _clear_auth_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=AUTH_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=settings.jwt_cookie_secure,
        path="/",
    )


def _user_to_current_response(user: User) -> CurrentUserResponse:
    return CurrentUserResponse(
        id=user.id,
        username=user.username,
        permissions=normalize_permissions(user.permissions_json or []),
        is_virtual_admin=False,
    )


def _principal_to_current_response(principal: AuthPrincipal) -> CurrentUserResponse:
    return CurrentUserResponse(
        id=principal.user_id,
        username=principal.username,
        permissions=normalize_permissions(principal.permissions),
        is_virtual_admin=principal.is_virtual_admin,
    )


@router.get("/status", response_model=AuthStatusResponse)
async def get_auth_status(
    request: Request,
    authorization: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
    session: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    service: AuthService = Depends(get_auth_service),
) -> AuthStatusResponse:
    """Report JWT auth mode, first-run setup requirement, and active session user."""
    jwt_secret = settings.jwt_secret_key.strip()
    admin_key = settings.admin_api_key.strip()

    if not jwt_secret:
        if not admin_key:
            return AuthStatusResponse(
                auth_enabled=False,
                needs_setup=False,
                authenticated=True,
                user=None,
            )
        provided = ""
        if authorization and authorization.strip().lower().startswith("bearer "):
            provided = authorization.strip()[7:].strip()
        elif x_admin_key:
            provided = x_admin_key.strip()
        is_valid = bool(provided) and hmac.compare_digest(provided, admin_key)
        return AuthStatusResponse(
            auth_enabled=False,
            needs_setup=False,
            authenticated=is_valid,
            user=None,
        )

    needs_setup = not await service.has_any_users(session)
    try:
        principal = await get_current_principal(
            request=request,
            authorization=authorization,
            x_admin_key=x_admin_key,
            session=session,
            settings=settings,
        )
    except (UnauthorizedError, ForbiddenError):
        return AuthStatusResponse(
            auth_enabled=True,
            needs_setup=needs_setup,
            authenticated=False,
            user=None,
        )

    return AuthStatusResponse(
        auth_enabled=True,
        needs_setup=needs_setup,
        authenticated=True,
        user=_principal_to_current_response(principal),
    )


@router.post("/setup", response_model=CurrentUserResponse, status_code=status.HTTP_201_CREATED)
async def setup_first_admin(
    payload: SetupAdminRequest,
    response: Response,
    session: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    service: AuthService = Depends(get_auth_service),
) -> CurrentUserResponse:
    """Create the initial super-admin account once and issue an HttpOnly JWT cookie."""
    if not settings.jwt_secret_key.strip():
        raise ValidationError("JWT authentication is not enabled.")
    user = await service.setup_first_admin(session, payload)
    token = create_access_token(user.id, user.username, settings)
    _set_auth_cookie(response, token, settings)
    return _user_to_current_response(user)


@router.post("/login", response_model=CurrentUserResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
    settings: Settings = Depends(get_app_settings),
    service: AuthService = Depends(get_auth_service),
) -> CurrentUserResponse:
    """Authenticate username/password and set an HttpOnly JWT cookie."""
    if not settings.jwt_secret_key.strip():
        raise ValidationError("JWT authentication is not enabled.")
    client_ip = request.client.host if request.client else "unknown"
    user = await service.authenticate_user(
        session,
        redis,
        payload.username,
        payload.password,
        client_ip,
    )
    token = create_access_token(user.id, user.username, settings)
    _set_auth_cookie(response, token, settings)
    return _user_to_current_response(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    response: Response,
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Clear the HttpOnly JWT authentication cookie."""
    _clear_auth_cookie(response, settings)


@router.get("/me", response_model=CurrentUserResponse)
async def get_me(
    principal: AuthPrincipal = Depends(get_current_principal),
) -> CurrentUserResponse:
    """Return the currently authenticated user and effective permissions."""
    return _principal_to_current_response(principal)


@router.post("/change-password", status_code=status.HTTP_204_NO_CONTENT)
async def change_password(
    payload: ChangePasswordRequest,
    session: AsyncSession = Depends(get_db),
    principal: AuthPrincipal = Depends(get_current_principal),
    service: AuthService = Depends(get_auth_service),
) -> None:
    """Allow an authenticated database user to change their own password."""
    if principal.user_id is None:
        raise ValidationError("Virtual admin key cannot change password.")
    await service.change_password(session, principal.user_id, payload)
