export interface CollectionSettings {
  llm_model: string | null;
  temperature: number;
  max_tokens: number;
  top_k: number;
  dense_weight: number;
  lexical_weight: number;
  use_reranker: boolean;
  allow_general_chat: boolean;
  parent_chunk_size: number;
  child_chunk_size: number;
  child_overlap: number;
}

export interface Collection {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  description: string | null;
  settings: CollectionSettings;
  document_count: number;
  created_at: string;
  updated_at: string;
}

export interface DocumentItem {
  id: string;
  collection_id: string;
  filename: string;
  sha256_hash: string;
  file_size_bytes: number;
  status: 'queued' | 'processing' | 'pending_review' | 'reindexing' | 'ready' | 'failed' | string;
  ocr_engine: string;
  page_count: number;
  chunk_count: number;
  error_message: string | null;
  arq_job_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentProgress {
  document_id: string;
  status: string;
  stage: string;
  current_page: number;
  total_pages: number;
  percent: number;
  message: string;
  error_message: string | null;
}

export interface DocumentPage {
  page_number: number;
  markdown_content: string;
  char_count: number;
  has_tables: boolean;
  has_math: boolean;
  ocr_duration_ms: number;
}

export interface DocumentPageUpdateItem {
  page_number: number;
  markdown_content: string;
}

export interface CitationItem {
  index: number;
  document_id: string;
  filename: string;
  page_number: number;
  page_end: number;
  heading_path: string;
  snippet: string;
  parent_content: string;
  score: number;
}

export interface ChatSession {
  id: string;
  collection_id: string;
  title: string;
  model: string;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | string;
  content: string;
  rewritten_query: string | null;
  citations: CitationItem[];
  latency_ms: number | null;
  token_usage: Record<string, unknown> | null;
  created_at: string;
}

export interface ChatSessionDetail extends ChatSession {
  messages: ChatMessage[];
}

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'none';
export type RerankerProvider = 'disabled' | 'http';
export type SubLLMProvider = 'disabled' | 'openai_compatible' | 'ollama';

export interface RuntimeSettingsValues {
  // Core MVP (14)
  retrieval_min_vector_similarity: number;
  retrieval_exact_lexical_trgm_threshold: number;
  retrieval_min_reranker_score: number;
  llm_max_context_chars: number;
  llm_max_history_message_chars: number;
  llm_model: string;
  llm_available_models: string;
  llm_reasoning_effort: ReasoningEffort;
  no_context_refusal_enabled: boolean;
  reranker_provider: RerankerProvider;
  prompt_guard_provider: SubLLMProvider;
  query_rewriter_provider: SubLLMProvider;
  contextualizer_provider: SubLLMProvider;
  external_api_public_base_url: string;
  // Advanced Tuning (25)
  ocr_render_dpi: number;
  ocr_timeout_seconds: number;
  llm_rate_limit_max_retries: number;
  llm_rate_limit_max_wait_seconds: number;
  query_rewriter_model: string;
  query_rewriter_temperature: number;
  query_rewriter_max_tokens: number;
  query_rewriter_timeout_seconds: number;
  query_rewriter_history_messages: number;
  query_rewriter_reasoning_effort: ReasoningEffort;
  query_rewriter_fail_open: boolean;
  reranker_timeout_seconds: number;
  prompt_guard_model: string;
  prompt_guard_timeout_seconds: number;
  prompt_guard_block_controversial: boolean;
  prompt_guard_fail_open: boolean;
  contextualizer_model: string;
  contextualizer_temperature: number;
  contextualizer_max_tokens: number;
  contextualizer_timeout_seconds: number;
  contextualizer_concurrency: number;
  contextualizer_rate_limit_max_retries: number;
  contextualizer_rate_limit_max_wait_seconds: number;
  contextualizer_reasoning_effort: ReasoningEffort;
  contextualizer_fail_open: boolean;
}

export type RuntimeSettingsUpdate = {
  [K in keyof RuntimeSettingsValues]?: RuntimeSettingsValues[K] | null;
} & {
  reset_all?: boolean;
};

export interface RuntimeSettingsResponse {
  effective: RuntimeSettingsValues;
  defaults: RuntimeSettingsValues;
  overridden_keys: Array<keyof RuntimeSettingsValues>;
  updated_at: string | null;
}

export interface ModelSettings {
  llm_default_model: string;
  llm_available_models: string[];
  llm_api_base_url: string;
  embedding_model: string;
  embedding_dimension: number;
  ocr_model: string;
  ocr_api_base_url: string;
  reranker_provider: string;
  reranker_model: string;
  prompt_guard_provider: string;
  prompt_guard_model: string;
  prompt_guard_api_base_url: string;
  no_context_refusal_enabled: boolean;
  query_rewriter_provider: string;
  query_rewriter_model: string;
  query_rewriter_api_base_url: string;
  contextualizer_provider: string;
  contextualizer_model: string;
  contextualizer_api_base_url: string;
}

export interface ComponentHealth {
  status: 'healthy' | 'degraded' | 'unhealthy' | 'disabled' | string;
  details: Record<string, unknown>;
}

export interface SystemHealth {
  status: string;
  postgres: ComponentHealth;
  redis: ComponentHealth;
  arq_worker: ComponentHealth;
  ocr_server: ComponentHealth;
  ollama: ComponentHealth;
  llm: ComponentHealth;
  reranker: ComponentHealth;
  prompt_guard: ComponentHealth;
  query_rewriter: ComponentHealth;
  contextualizer: ComponentHealth;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  system_name: string;
  description: string | null;
  token_prefix: string;
  allowed_collection_ids: string[] | null;
  is_active: boolean;
  expires_at: string | null;
  last_used_at: string | null;
  request_count: number;
  total_tokens: number;
  created_at: string;
  updated_at: string;
}

export interface ApiKeyCreatePayload {
  name: string;
  system_name: string;
  description?: string | null;
  allowed_collection_ids?: string[] | null;
  expires_at?: string | null;
}

export interface ApiKeyCreatedResponse extends ApiKeyItem {
  token: string;
  env_snippet: string;
  curl_snippet: string;
}

export interface DashboardSummary {
  total_requests: number;
  success_count: number;
  avg_latency_ms: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  avg_ttft_ms: number;
  p50_ttft_ms: number;
  p95_ttft_ms: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  unique_employees: number;
  guard_blocked_count: number;
  guard_blocked_rate: number;
  no_context_count: number;
  no_context_rate: number;
  error_count: number;
  error_rate: number;
}

export interface DailyTrendPoint {
  date: string;
  requests: number;
  total_tokens: number;
  avg_latency_ms: number;
  avg_ttft_ms: number;
  guard_blocked: number;
  no_context: number;
}

export interface SystemUsageItem {
  system_name: string;
  source: string;
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  avg_latency_ms: number;
  guard_blocked_rate: number;
}

export interface TopDocumentItem {
  document_id: string;
  filename: string;
  citation_count: number;
  avg_score: number;
}

export interface TopQuestionItem {
  question: string;
  count: number;
  avg_latency_ms: number;
  last_asked_at: string;
}

export interface BranchUsageItem {
  branch: string;
  requests: number;
  unique_employees: number;
  total_tokens: number;
  avg_latency_ms: number;
}

export interface EmployeeUsageItem {
  employee_id: string;
  branch: string;
  requests: number;
  total_tokens: number;
  avg_latency_ms: number;
  last_used_at: string;
}

export interface GuardrailCategoryCount {
  category: string;
  count: number;
}

export interface GuardrailBreakdown {
  guard_blocked_count: number;
  guard_blocked_rate: number;
  no_context_count: number;
  no_context_rate: number;
  categories: GuardrailCategoryCount[];
}

export interface KnowledgeGapItem {
  question: string;
  count: number;
  last_asked_at: string;
}

export interface DashboardFilterOptions {
  systems: string[];
  branches: string[];
  collections: Array<{ id: string; name: string; slug: string }>;
}

export interface DashboardResponse {
  date_from: string;
  date_to: string;
  trend_granularity?: 'day' | 'hour';
  summary: DashboardSummary;
  daily_trend: DailyTrendPoint[];
  by_system: SystemUsageItem[];
  top_documents: TopDocumentItem[];
  top_questions: TopQuestionItem[];
  by_branch: BranchUsageItem[];
  by_employee: EmployeeUsageItem[];
  guardrail_breakdown: GuardrailBreakdown;
  knowledge_gaps: KnowledgeGapItem[];
  filter_options: DashboardFilterOptions;
}

export type PermissionKey =
  | 'dashboard:view'
  | 'chat:use'
  | 'kb:manage'
  | 'api_keys:manage'
  | 'settings:manage'
  | 'health:view'
  | 'users:manage';

export interface CurrentUser {
  id: string | null;
  username: string;
  permissions: PermissionKey[];
  is_virtual_admin: boolean;
}

export interface AuthStatus {
  auth_enabled: boolean;
  needs_setup: boolean;
  authenticated: boolean;
  user: CurrentUser | null;
}

export interface UserItem {
  id: string;
  username: string;
  permissions: PermissionKey[];
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}
