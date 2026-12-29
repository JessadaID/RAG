"""Domain exceptions and FastAPI exception handlers."""

from fastapi import FastAPI, Request, status
from fastapi.responses import JSONResponse


class RAGError(Exception):
    """Base domain exception."""

    def __init__(
        self, message: str, status_code: int = status.HTTP_500_INTERNAL_SERVER_ERROR
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class NotFoundError(RAGError):
    """Raised when a requested resource does not exist."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_404_NOT_FOUND)


class ConflictError(RAGError):
    """Raised on duplicate or conflicting state."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_409_CONFLICT)


class ValidationError(RAGError):
    """Raised when input validation fails."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_422_UNPROCESSABLE_CONTENT)


class UnauthorizedError(RAGError):
    """Raised when an API token is missing, invalid, inactive, or expired."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_401_UNAUTHORIZED)


class ForbiddenError(RAGError):
    """Raised when an API token lacks permission to access a resource."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_403_FORBIDDEN)


class ProviderError(RAGError):
    """Raised when an external model/OCR/embedding provider fails."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_502_BAD_GATEWAY)


class RateLimitError(RAGError):
    """Raised when upstream API rate limit is exceeded."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status.HTTP_429_TOO_MANY_REQUESTS)


def register_exception_handlers(app: FastAPI) -> None:
    """Attach unified JSON error handlers to FastAPI app."""

    @app.exception_handler(RAGError)
    async def handle_rag_error(_request: Request, exc: RAGError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.message, "error_type": type(exc).__name__},
        )
