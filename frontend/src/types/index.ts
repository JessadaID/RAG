export interface CollectionSettings {
  groq_model: string | null;
  temperature: number;
  max_tokens: number;
  top_k: number;
  dense_weight: number;
  lexical_weight: number;
  use_reranker: boolean;
  use_tools: boolean;
  enabled_tools: string[] | null;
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
  status: 'queued' | 'processing' | 'ready' | 'failed' | string;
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

export interface ToolMetadata {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCallTraceItem {
  tool_call_id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'success' | 'error' | 'timeout' | string;
  output: string;
  error: string | null;
  duration_ms: number | null;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | string;
  content: string;
  rewritten_query: string | null;
  citations: CitationItem[];
  tool_calls?: ToolCallTraceItem[];
  latency_ms: number | null;
  token_usage: Record<string, unknown> | null;
  created_at: string;
}

export interface ChatSessionDetail extends ChatSession {
  messages: ChatMessage[];
}

export interface ModelSettings {
  groq_default_model: string;
  groq_available_models: string[];
  llm_api_base_url: string;
  embedding_model: string;
  embedding_dimension: number;
  ocr_model: string;
  ocr_api_base_url: string;
  reranker_provider: string;
  reranker_model: string;
  prompt_guard_provider: string;
  prompt_guard_model: string;
  query_rewriter_provider: string;
  query_rewriter_model: string;
  query_rewriter_api_base_url: string;
  tools_enabled: boolean;
  tools_max_iterations: number;
  tools_timeout_seconds: number;
  available_tools: ToolMetadata[];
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
  groq: ComponentHealth;
  reranker: ComponentHealth;
  prompt_guard: ComponentHealth;
  query_rewriter: ComponentHealth;
}
