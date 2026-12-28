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
MAX_LEXICAL_QUERY_TERMS = 12
JOB_PROGRESS_TTL_SECONDS = 86400
OCR_MAX_IMAGE_SIDE_PX = 2048
OCR_MAX_RETRIES = 3
DEFAULT_RERANKER_TIMEOUT_SECONDS = 5.0
DEFAULT_PROMPT_GUARD_TIMEOUT_SECONDS = 2.0
DEFAULT_PROMPT_GUARD_MAX_TOKENS = 64
DEFAULT_CONTEXTUALIZER_TEMPERATURE = 0.0
DEFAULT_CONTEXTUALIZER_MAX_TOKENS = 120
DEFAULT_CONTEXTUALIZER_TIMEOUT_SECONDS = 15.0
DEFAULT_CONTEXTUALIZER_CONCURRENCY = 4
DEFAULT_CONTEXTUALIZER_RATE_LIMIT_MAX_RETRIES = 2
DEFAULT_CONTEXTUALIZER_RATE_LIMIT_MAX_WAIT_SECONDS = 12.0
DEFAULT_CONTEXTUALIZER_REASONING_EFFORT = "none"
DEFAULT_CONTEXTUALIZER_DOC_OVERVIEW_CHARS = 1500
DEFAULT_CONTEXTUALIZER_PARENT_CHARS = 2400
MAX_CONTEXTUAL_SUMMARY_CHARS = 450
DEFAULT_COLLECTION_TOP_K = 3
DEFAULT_COLLECTION_MAX_TOKENS = 1024
DEFAULT_MIN_VECTOR_SIMILARITY = 0.55
DEFAULT_EXACT_LEXICAL_TRGM_THRESHOLD = 0.80
DEFAULT_MIN_RERANKER_SCORE = 0.05
DEFAULT_MAX_CONTEXT_CHARS = 4500
DEFAULT_MAX_HISTORY_MESSAGE_CHARS = 600
DEFAULT_LLM_API_BASE_URL = "https://api.groq.com/openai/v1"
DEFAULT_GROQ_REASONING_EFFORT = "low"
DEFAULT_GROQ_RATE_LIMIT_MAX_RETRIES = 2
DEFAULT_GROQ_RATE_LIMIT_MAX_WAIT_SECONDS = 12.0
DEFAULT_QUERY_REWRITER_TEMPERATURE = 0.0
DEFAULT_QUERY_REWRITER_MAX_TOKENS = 192
DEFAULT_QUERY_REWRITER_TIMEOUT_SECONDS = 5.0
DEFAULT_QUERY_REWRITER_HISTORY_MESSAGES = 6
DEFAULT_QUERY_REWRITER_REASONING_EFFORT = "none"
MAX_REWRITTEN_QUERY_CHARS = 500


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

    # Redis (ARQ Queue & Job Progress)
    redis_url: str = Field(default="redis://localhost:6380/0")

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

    # Main Answer LLM (OpenAI-compatible; falls back to legacy GROQ_* values)
    llm_api_base_url: str = Field(default="")
    llm_api_key: str = Field(default="")
    llm_model: str = Field(default="")
    llm_available_models: str = Field(default="")
    llm_reasoning_effort: str = Field(default="")
    llm_rate_limit_max_retries: int | None = Field(default=None, ge=0, le=5)
    llm_rate_limit_max_wait_seconds: float | None = Field(default=None, ge=0.0, le=60.0)

    # Legacy Groq LLM settings (retained as automatic fallbacks for LLM_*)
    groq_api_key: str = Field(default="")
    groq_model: str = Field(default="openai/gpt-oss-120b")
    groq_available_models: str = Field(
        default="openai/gpt-oss-120b,openai/gpt-oss-20b"
    )
    groq_api_base_url: str = Field(default=DEFAULT_LLM_API_BASE_URL)
    groq_reasoning_effort: str = Field(default=DEFAULT_GROQ_REASONING_EFFORT)
    groq_rate_limit_max_retries: int = Field(
        default=DEFAULT_GROQ_RATE_LIMIT_MAX_RETRIES, ge=0, le=5
    )
    groq_rate_limit_max_wait_seconds: float = Field(
        default=DEFAULT_GROQ_RATE_LIMIT_MAX_WAIT_SECONDS, ge=0.0, le=60.0
    )

    # Dedicated Query Rewriter LLM (disabled | openai_compatible | ollama)
    query_rewriter_provider: str = Field(default="disabled")
    query_rewriter_api_base_url: str = Field(default="")
    query_rewriter_api_key: str = Field(default="")
    query_rewriter_model: str = Field(default="")
    query_rewriter_temperature: float = Field(
        default=DEFAULT_QUERY_REWRITER_TEMPERATURE, ge=0.0, le=1.0
    )
    query_rewriter_max_tokens: int = Field(
        default=DEFAULT_QUERY_REWRITER_MAX_TOKENS, ge=32, le=1024
    )
    query_rewriter_timeout_seconds: float = Field(
        default=DEFAULT_QUERY_REWRITER_TIMEOUT_SECONDS, ge=0.5, le=30.0
    )
    query_rewriter_history_messages: int = Field(
        default=DEFAULT_QUERY_REWRITER_HISTORY_MESSAGES, ge=0, le=20
    )
    query_rewriter_reasoning_effort: str = Field(
        default=DEFAULT_QUERY_REWRITER_REASONING_EFFORT
    )
    query_rewriter_fail_open: bool = Field(default=True)

    # Retrieval Relevance Thresholds & Token Budget Guardrails
    retrieval_min_vector_similarity: float = Field(
        default=DEFAULT_MIN_VECTOR_SIMILARITY, ge=0.0, le=1.0
    )
    retrieval_exact_lexical_trgm_threshold: float = Field(
        default=DEFAULT_EXACT_LEXICAL_TRGM_THRESHOLD, ge=0.0, le=1.0
    )
    retrieval_min_reranker_score: float = Field(
        default=DEFAULT_MIN_RERANKER_SCORE, ge=0.0, le=1.0
    )
    llm_max_context_chars: int = Field(
        default=DEFAULT_MAX_CONTEXT_CHARS, ge=500, le=32000
    )
    llm_max_history_message_chars: int = Field(
        default=DEFAULT_MAX_HISTORY_MESSAGE_CHARS, ge=100, le=8000
    )

    # Optional Reranker
    reranker_provider: str = Field(default="disabled")
    reranker_api_url: str = Field(default="")
    reranker_api_key: str = Field(default="")
    reranker_model: str = Field(default="BAAI/bge-reranker-v2-m3")
    reranker_timeout_seconds: float = Field(
        default=DEFAULT_RERANKER_TIMEOUT_SECONDS, ge=0.5, le=60.0
    )

    # Optional Prompt Guard (disabled | openai_compatible | ollama) & No-Context Guardrail
    prompt_guard_provider: str = Field(default="disabled")
    prompt_guard_api_base_url: str = Field(default="")
    prompt_guard_api_key: str = Field(default="")
    prompt_guard_model: str = Field(default="sileader/qwen3guard:0.6b")
    prompt_guard_timeout_seconds: float = Field(
        default=DEFAULT_PROMPT_GUARD_TIMEOUT_SECONDS, ge=0.2, le=30.0
    )
    prompt_guard_block_controversial: bool = Field(default=False)
    prompt_guard_fail_open: bool = Field(default=True)
    no_context_refusal_enabled: bool = Field(default=True)

    # Optional Anthropic Contextual Retrieval LLM (disabled | openai_compatible | ollama)
    contextualizer_provider: str = Field(default="disabled")
    contextualizer_api_base_url: str = Field(default="")
    contextualizer_api_key: str = Field(default="")
    contextualizer_model: str = Field(default="")
    contextualizer_temperature: float = Field(
        default=DEFAULT_CONTEXTUALIZER_TEMPERATURE, ge=0.0, le=1.0
    )
    contextualizer_max_tokens: int = Field(
        default=DEFAULT_CONTEXTUALIZER_MAX_TOKENS, ge=32, le=512
    )
    contextualizer_timeout_seconds: float = Field(
        default=DEFAULT_CONTEXTUALIZER_TIMEOUT_SECONDS, ge=1.0, le=60.0
    )
    contextualizer_concurrency: int = Field(
        default=DEFAULT_CONTEXTUALIZER_CONCURRENCY, ge=1, le=16
    )
    contextualizer_rate_limit_max_retries: int = Field(
        default=DEFAULT_CONTEXTUALIZER_RATE_LIMIT_MAX_RETRIES, ge=0, le=5
    )
    contextualizer_rate_limit_max_wait_seconds: float = Field(
        default=DEFAULT_CONTEXTUALIZER_RATE_LIMIT_MAX_WAIT_SECONDS, ge=0.0, le=60.0
    )
    contextualizer_reasoning_effort: str = Field(
        default=DEFAULT_CONTEXTUALIZER_REASONING_EFFORT
    )
    contextualizer_fail_open: bool = Field(default=True)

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
        if normalized not in {"disabled", "openai_compatible", "ollama"}:
            raise ValueError(
                "PROMPT_GUARD_PROVIDER must be one of: disabled, openai_compatible, ollama"
            )
        return normalized

    @field_validator("contextualizer_provider")
    @classmethod
    def validate_contextualizer_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"disabled", "openai_compatible", "ollama"}:
            raise ValueError(
                "CONTEXTUALIZER_PROVIDER must be one of: disabled, openai_compatible, ollama"
            )
        return normalized

    @field_validator("contextualizer_reasoning_effort")
    @classmethod
    def validate_contextualizer_reasoning_effort(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"low", "medium", "high", "none"}:
            raise ValueError(
                "CONTEXTUALIZER_REASONING_EFFORT must be one of: low, medium, high, none"
            )
        return normalized

    @field_validator("groq_reasoning_effort")
    @classmethod
    def validate_groq_reasoning_effort(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"low", "medium", "high", "none"}:
            raise ValueError("GROQ_REASONING_EFFORT must be one of: low, medium, high, none")
        return normalized

    @field_validator("llm_reasoning_effort")
    @classmethod
    def validate_llm_reasoning_effort(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"", "low", "medium", "high", "none"}:
            raise ValueError("LLM_REASONING_EFFORT must be one of: low, medium, high, none")
        return normalized

    @field_validator("query_rewriter_provider")
    @classmethod
    def validate_query_rewriter_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"disabled", "openai_compatible", "ollama"}:
            raise ValueError(
                "QUERY_REWRITER_PROVIDER must be one of: disabled, openai_compatible, ollama"
            )
        return normalized

    @field_validator("query_rewriter_reasoning_effort")
    @classmethod
    def validate_query_rewriter_reasoning_effort(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"low", "medium", "high", "none"}:
            raise ValueError(
                "QUERY_REWRITER_REASONING_EFFORT must be one of: low, medium, high, none"
            )
        return normalized

    @property
    def effective_llm_api_base_url(self) -> str:
        """Return Main Answer LLM base URL preferring LLM_* over legacy GROQ_*."""
        return (
            self.llm_api_base_url.strip()
            or self.groq_api_base_url.strip()
            or DEFAULT_LLM_API_BASE_URL
        )

    @property
    def effective_llm_api_key(self) -> str:
        """Return Main Answer LLM API key preferring LLM_* over legacy GROQ_*."""
        return self.llm_api_key.strip() or self.groq_api_key.strip()

    @property
    def effective_llm_model(self) -> str:
        """Return Main Answer LLM default model preferring LLM_* over legacy GROQ_*."""
        return self.llm_model.strip() or self.groq_model.strip()

    @property
    def effective_llm_available_models_list(self) -> list[str]:
        """Return ordered unique list of Main Answer LLM models preferring LLM_*."""
        raw_models = self.llm_available_models.strip() or self.groq_available_models
        items: list[str] = []
        for model_name in raw_models.split(","):
            cleaned = model_name.strip()
            if cleaned and cleaned not in items:
                items.append(cleaned)
        default_model = self.effective_llm_model
        if default_model and default_model not in items:
            items.insert(0, default_model)
        return items

    @property
    def effective_llm_reasoning_effort(self) -> str:
        """Return Main Answer LLM reasoning effort preferring LLM_* over legacy GROQ_*."""
        return (self.llm_reasoning_effort or self.groq_reasoning_effort).strip().lower()

    @property
    def effective_llm_rate_limit_max_retries(self) -> int:
        """Return Main Answer LLM 429 retry cap preferring LLM_* over legacy GROQ_*."""
        if self.llm_rate_limit_max_retries is not None:
            return self.llm_rate_limit_max_retries
        return self.groq_rate_limit_max_retries

    @property
    def effective_llm_rate_limit_max_wait_seconds(self) -> float:
        """Return Main Answer LLM 429 max wait preferring LLM_* over legacy GROQ_*."""
        if self.llm_rate_limit_max_wait_seconds is not None:
            return self.llm_rate_limit_max_wait_seconds
        return self.groq_rate_limit_max_wait_seconds

    @property
    def groq_available_models_list(self) -> list[str]:
        """Backward-compatible alias for effective_llm_available_models_list."""
        return self.effective_llm_available_models_list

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
