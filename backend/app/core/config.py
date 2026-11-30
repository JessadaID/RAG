"""Application configuration driven by environment variables and named constants."""

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]

# Named system constants (no magic numbers)
DEFAULT_TENANT_ID = "default"
DEFAULT_COLLECTION_SLUG = "general"
DEFAULT_COLLECTION_NAME = "General"
DEFAULT_EMBEDDING_DIMENSION = 1024
DEFAULT_EMBEDDING_BATCH_SIZE = 16
DEFAULT_RRF_K = 60
DEFAULT_HNSW_EF_SEARCH = 100
DEFAULT_OVERSAMPLE_MULTIPLIER = 5
DEFAULT_MIN_FETCH_LIMIT = 30
DEFAULT_TRGM_SIMILARITY_THRESHOLD = 0.20
DEFAULT_PARENT_CHUNK_SIZE = 1600
DEFAULT_CHILD_CHUNK_SIZE = 500
DEFAULT_CHILD_OVERLAP = 80
DEFAULT_MAX_ATOMIC_CHUNK_SIZE = 2800
MAX_UPLOAD_SIZE_BYTES = 50 * 1024 * 1024
MAX_HISTORY_TURNS = 6
FOLLOW_UP_HISTORY_USER_TURNS = 2
FOLLOW_UP_SHORT_CONTENT_TOKEN_THRESHOLD = 3
FOLLOW_UP_SHORT_CHAR_THRESHOLD = 28
FOLLOW_UP_BLEND_WEIGHTS_1 = (0.70, 0.30)
FOLLOW_UP_BLEND_WEIGHTS_2 = (0.65, 0.25, 0.10)
FOLLOW_UP_LEXICAL_HISTORY_TERMS = 3
MAX_LEXICAL_QUERY_TERMS = 12
JOB_PROGRESS_TTL_SECONDS = 86400
OCR_MAX_IMAGE_SIDE_PX = 2048
OCR_MAX_RETRIES = 3
DEFAULT_RERANKER_TIMEOUT_SECONDS = 5.0
DEFAULT_PROMPT_GUARD_TIMEOUT_SECONDS = 2.0
DEFAULT_PROMPT_GUARD_MAX_TOKENS = 64


class Settings(BaseSettings):
    """Application settings loaded from root .env or environment."""

    model_config = SettingsConfigDict(
        env_file=(str(REPO_ROOT / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Database
    database_url: str = Field(
        default="postgresql+asyncpg://rag:rag_password@localhost:5432/rag_db"
    )
    db_pool_size: int = Field(default=15, ge=1, le=100)
    db_max_overflow: int = Field(default=10, ge=0, le=100)

    # Redis & Cache
    redis_url: str = Field(default="redis://localhost:6380/0")
    cache_enabled: bool = Field(default=True)
    cache_embedding_ttl_seconds: int = Field(default=604800, ge=60)
    cache_answer_ttl_seconds: int = Field(default=3600, ge=60)

    # Local Disk Storage
    storage_dir: str = Field(default="./storage")

    # OpenThai 2.1 OCR (OpenAI-compatible HTTP server)
    ocr_api_base_url: str = Field(default="http://localhost:8001/v1")
    ocr_api_key: str = Field(default="")
    ocr_model: str = Field(default="openthai2.1-ocr-text")
    ocr_render_dpi: int = Field(default=200, ge=72, le=400)
    ocr_timeout_seconds: float = Field(default=120.0, ge=10.0)

    # Dense Embedding (Ollama BAAI/bge-m3)
    ollama_base_url: str = Field(default="http://localhost:11434")
    embedding_model: str = Field(default="bge-m3:latest")
    embedding_dimension: int = Field(default=DEFAULT_EMBEDDING_DIMENSION)

    # Groq LLM
    groq_api_key: str = Field(default="")
    groq_model: str = Field(default="openai/gpt-oss-120b")
    groq_available_models: str = Field(
        default="openai/gpt-oss-120b,openai/gpt-oss-20b"
    )
    groq_api_base_url: str = Field(default="https://api.groq.com/openai/v1")

    # Optional Reranker
    reranker_provider: str = Field(default="disabled")
    reranker_api_url: str = Field(default="")
    reranker_api_key: str = Field(default="")
    reranker_model: str = Field(default="BAAI/bge-reranker-v2-m3")
    reranker_timeout_seconds: float = Field(
        default=DEFAULT_RERANKER_TIMEOUT_SECONDS, ge=0.5, le=60.0
    )

    # Optional Prompt Guard (Qwen3Guard via Ollama)
    prompt_guard_provider: str = Field(default="disabled")
    prompt_guard_model: str = Field(default="sileader/qwen3guard:0.6b")
    prompt_guard_timeout_seconds: float = Field(
        default=DEFAULT_PROMPT_GUARD_TIMEOUT_SECONDS, ge=0.2, le=30.0
    )
    prompt_guard_block_controversial: bool = Field(default=False)
    prompt_guard_fail_open: bool = Field(default=True)

    # CORS
    cors_origins: str = Field(default="http://localhost:5173,http://127.0.0.1:5173")

    @field_validator("reranker_provider")
    @classmethod
    def validate_reranker_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"disabled", "http", "local"}:
            raise ValueError("RERANKER_PROVIDER must be one of: disabled, http, local")
        return normalized

    @field_validator("prompt_guard_provider")
    @classmethod
    def validate_prompt_guard_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"disabled", "ollama"}:
            raise ValueError("PROMPT_GUARD_PROVIDER must be one of: disabled, ollama")
        return normalized

    @property
    def groq_available_models_list(self) -> list[str]:
        """Return ordered unique list of Groq models configured in .env."""
        items = [m.strip() for m in self.groq_available_models.split(",") if m.strip()]
        if self.groq_model and self.groq_model not in items:
            items.insert(0, self.groq_model)
        return items

    @property
    def cors_origins_list(self) -> list[str]:
        """Return parsed CORS origins list."""
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def resolved_storage_dir(self) -> Path:
        """Resolve storage directory relative to repository root if not absolute."""
        path = Path(self.storage_dir)
        if path.is_absolute():
            return path
        return (REPO_ROOT / path).resolve()


@lru_cache
def get_settings() -> Settings:
    """Return cached singleton Settings instance."""
    return Settings()
