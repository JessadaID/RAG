import type {
  ChatSession,
  ChatSessionDetail,
  Collection,
  CollectionSettings,
  DocumentItem,
  DocumentPage,
  DocumentProgress,
  ModelSettings,
  SystemHealth,
  ToolCallTraceItem,
} from '../types';

const API_BASE = '/api/v1';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as { detail?: string };
      if (payload.detail) detail = payload.detail;
    } catch {
      // ignore non-json error bodies
    }
    throw new ApiError(detail, res.status);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export const api = {
  // Collections
  listCollections: () => requestJson<Collection[]>('/collections'),
  createCollection: (data: { name: string; description?: string }) =>
    requestJson<Collection>('/collections', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCollection: (
    id: string,
    data: { name?: string; description?: string; settings?: CollectionSettings }
  ) =>
    requestJson<Collection>(`/collections/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteCollection: (id: string) =>
    requestJson<void>(`/collections/${id}`, { method: 'DELETE' }),

  // Documents
  listDocuments: (collectionId: string) =>
    requestJson<DocumentItem[]>(`/collections/${collectionId}/documents`),
  uploadDocument: (collectionId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return requestJson<{ document_id: string; job_id: string; status: string; filename: string }>(
      `/collections/${collectionId}/documents/upload`,
      { method: 'POST', body: form }
    );
  },
  getDocumentProgress: (documentId: string) =>
    requestJson<DocumentProgress>(`/documents/${documentId}/progress`),
  getDocumentPages: (documentId: string) =>
    requestJson<DocumentPage[]>(`/documents/${documentId}/pages`),
  getDocumentDownloadUrl: (documentId: string) => `${API_BASE}/documents/${documentId}/download`,
  reindexDocument: (documentId: string) =>
    requestJson<{ document_id: string; job_id: string; status: string }>(
      `/documents/${documentId}/reindex`,
      { method: 'POST' }
    ),
  deleteDocument: (documentId: string) =>
    requestJson<void>(`/documents/${documentId}`, { method: 'DELETE' }),

  // Chat Sessions
  listSessions: (collectionId: string) =>
    requestJson<ChatSession[]>(`/collections/${collectionId}/sessions`),
  createSession: (collectionId: string, data?: { title?: string; model?: string }) =>
    requestJson<ChatSession>(`/collections/${collectionId}/sessions`, {
      method: 'POST',
      body: JSON.stringify(data ?? {}),
    }),
  getSessionDetail: (sessionId: string) =>
    requestJson<ChatSessionDetail>(`/sessions/${sessionId}`),
  deleteSession: (sessionId: string) =>
    requestJson<void>(`/sessions/${sessionId}`, { method: 'DELETE' }),

  // Settings & Health
  getModelSettings: () => requestJson<ModelSettings>('/settings/models'),
  getHealth: () => requestJson<SystemHealth>('/health'),
};

export interface SSEHandlers {
  onMeta?: (data: {
    session_id: string;
    model: string;
    rewritten_query: string | null;
    was_rewritten?: boolean;
    rewrite_latency_ms?: number;
    rewrite_fallback?: boolean;
    guard_blocked?: boolean;
    guard_categories?: string[];
  }) => void;
  onCitations?: (data: { citations: unknown[] }) => void;
  onToolCall?: (data: ToolCallTraceItem) => void;
  onToolResult?: (data: ToolCallTraceItem) => void;
  onToken?: (data: { delta: string }) => void;
  onDone?: (data: {
    message_id: string;
    latency_ms: number;
    token_usage: Record<string, unknown> | null;
    tool_calls_count?: number;
  }) => void;
  onError?: (data: { detail: string }) => void;
}

export async function streamChatMessage(
  sessionId: string,
  payload: Record<string, unknown>,
  handlers: SSEHandlers,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${API_BASE}/sessions/${sessionId}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok || !res.body) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as { detail?: string };
      if (err.detail) detail = err.detail;
    } catch {
      // ignore
    }
    throw new ApiError(detail, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchFrame = (frame: string) => {
    const lines = frame.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const parsed = JSON.parse(dataLines.join('\n'));
    if (eventName === 'meta') handlers.onMeta?.(parsed);
    else if (eventName === 'citations') handlers.onCitations?.(parsed);
    else if (eventName === 'tool_call') handlers.onToolCall?.(parsed);
    else if (eventName === 'tool_result') handlers.onToolResult?.(parsed);
    else if (eventName === 'token') handlers.onToken?.(parsed);
    else if (eventName === 'done') handlers.onDone?.(parsed);
    else if (eventName === 'error') handlers.onError?.(parsed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const frame = buffer.slice(0, sepIdx).trim();
      buffer = buffer.slice(sepIdx + 2);
      if (frame) dispatchFrame(frame);
      sepIdx = buffer.indexOf('\n\n');
    }
  }
}
