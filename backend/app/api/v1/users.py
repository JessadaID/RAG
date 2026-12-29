"""User management REST endpoints guarded by users:manage permission."""

from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, get_auth_service, get_db, require_permission
from app.core.security import normalize_permissions
from app.models.user import User
from app.schemas.auth import UserCreateRequest, UserResponse, UserUpdateRequest
from app.services.auth import AuthService

router = APIRouter(
    prefix="/users",
    tags=["Users"],
    dependencies=[Depends(require_permission("users:manage"))],
)


def _to_user_response(user: User) -> UserResponse:
    return UserResponse(
        id=user.id,
        username=user.username,
        permissions=normalize_permissions(user.permissions_json or []),
        is_active=user.is_active,
        last_login_at=user.last_login_at,
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


@router.get("", response_model=list[UserResponse])
async def list_users(
    session: AsyncSession = Depends(get_db),
    service: AuthService = Depends(get_auth_service),
) -> list[UserResponse]:
    """List all admin portal user accounts."""
    users = await service.list_users(session)
    return [_to_user_response(user) for user in users]


@router.post("", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: UserCreateRequest,
    session: AsyncSession = Depends(get_db),
    service: AuthService = Depends(get_auth_service),
) -> UserResponse:
    """Create a new admin portal user with selected checkbox permissions."""
    user = await service.create_user(session, payload)
    return _to_user_response(user)


@router.patch("/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: UUID,
    payload: UserUpdateRequest,
    session: AsyncSession = Depends(get_db),
    principal: AuthPrincipal = Depends(require_permission("users:manage")),
    service: AuthService = Depends(get_auth_service),
) -> UserResponse:
    """Update a user's password, checkbox permissions, or active status."""
    user = await service.update_user(session, principal.user_id, user_id, payload)
    return _to_user_response(user)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: UUID,
    session: AsyncSession = Depends(get_db),
    principal: AuthPrincipal = Depends(require_permission("users:manage")),
    service: AuthService = Depends(get_auth_service),
) -> None:
    """Delete an admin portal user account."""
    await service.delete_user(session, principal.user_id, user_id)
