import type {
  ApiKeyCreatedResponse,
  ApiKeyCreatePayload,
  ApiKeyItem,
  AuthStatus,
  ChatSession,
  ChatSessionDetail,
  Collection,
  CollectionSettings,
  CurrentUser,
  DashboardResponse,
  DocumentItem,
  DocumentPage,
  DocumentPageUpdateItem,
  DocumentProgress,
  ModelSettings,
  PermissionKey,
  RuntimeSettingsResponse,
  RuntimeSettingsUpdate,
  SystemHealth,
  UserItem,
} from '../types';

export interface AnalyticsQueryParams {
  days?: number;
  date_from?: string;
  date_to?: string;
  system_name?: string;
  branch?: string;
  collection_id?: string;
  source?: string;
  tz_offset_minutes?: number;
}

const ADMIN_KEY_STORAGE_KEY = 'rag_admin_api_key';

export function getAdminApiKey(): string {
  try {
    const stored = window.sessionStorage.getItem(ADMIN_KEY_STORAGE_KEY);
    if (stored) return stored;
  } catch {
    // ignore storage access issues
  }
  return (import.meta.env.VITE_ADMIN_API_KEY as string | undefined)?.trim() ?? '';
}

export function setAdminApiKey(key: string): void {
  const cleaned = key.trim();
  try {
    if (cleaned) {
      window.sessionStorage.setItem(ADMIN_KEY_STORAGE_KEY, cleaned);
    } else {
      window.sessionStorage.removeItem(ADMIN_KEY_STORAGE_KEY);
    }
  } catch {
    // ignore storage access issues
  }
}

function buildAdminHeaders(): Record<string, string> {
  const key = getAdminApiKey();
  return key ? { 'X-Admin-Key': key } : {};
}

function buildAnalyticsSearchParams(params: AnalyticsQueryParams): string {
  const qs = new URLSearchParams();
  if (params.days !== undefined) qs.set('days', String(params.days));
  if (params.date_from) qs.set('date_from', params.date_from);
  if (params.date_to) qs.set('date_to', params.date_to);
  if (params.system_name) qs.set('system_name', params.system_name);
  if (params.branch) qs.set('branch', params.branch);
  if (params.collection_id) qs.set('collection_id', params.collection_id);
  if (params.source) qs.set('source', params.source);
  if (params.tz_offset_minutes !== undefined) {
    qs.set('tz_offset_minutes', String(params.tz_offset_minutes));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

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
    credentials: 'include',
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...buildAdminHeaders(),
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

async function downloadFile(path: string, fallbackFilename: string): Promise<void> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: buildAdminHeaders(),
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
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fallbackFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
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
  updateDocumentPages: (documentId: string, pages: DocumentPageUpdateItem[]) =>
    requestJson<{ document_id: string; job_id: string; status: string; filename: string }>(
      `/documents/${documentId}/pages`,
      { method: 'PUT', body: JSON.stringify({ pages }) }
    ),
  fetchDocumentPageImage: async (
    documentId: string,
    pageNumber: number,
    signal?: AbortSignal
  ): Promise<Blob> => {
    const res = await fetch(`${API_BASE}/documents/${documentId}/pages/${pageNumber}/image`, {
      credentials: 'include',
      headers: buildAdminHeaders(),
      signal,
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
    return res.blob();
  },
  getDocumentDownloadUrl: (documentId: string) => `${API_BASE}/documents/${documentId}/download`,
  downloadDocument: (documentId: string, filename: string) =>
    downloadFile(`/documents/${documentId}/download`, filename),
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
  getRuntimeSettings: () => requestJson<RuntimeSettingsResponse>('/settings/runtime'),
  updateRuntimeSettings: (data: RuntimeSettingsUpdate) =>
    requestJson<RuntimeSettingsResponse>('/settings/runtime', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  getHealth: () => requestJson<SystemHealth>('/health'),

  // API Keys
  listApiKeys: () => requestJson<ApiKeyItem[]>('/api-keys'),
  createApiKey: (data: ApiKeyCreatePayload) =>
    requestJson<ApiKeyCreatedResponse>('/api-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateApiKey: (
    id: string,
    data: {
      name?: string;
      system_name?: string;
      description?: string | null;
      is_active?: boolean;
      allowed_collection_ids?: string[] | null;
      clear_allowed_collections?: boolean;
      expires_at?: string | null;
      clear_expires_at?: boolean;
    }
  ) =>
    requestJson<ApiKeyItem>(`/api-keys/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteApiKey: (id: string) =>
    requestJson<void>(`/api-keys/${id}`, { method: 'DELETE' }),

  // Analytics Dashboard
  getAnalyticsDashboard: (params: AnalyticsQueryParams = {}) =>
    requestJson<DashboardResponse>(
      `/analytics/dashboard${buildAnalyticsSearchParams(params)}`
    ),
  getAnalyticsExportUrl: (params: AnalyticsQueryParams = {}) =>
    `${API_BASE}/analytics/export.csv${buildAnalyticsSearchParams(params)}`,
  downloadAnalyticsCsv: (params: AnalyticsQueryParams = {}) =>
    downloadFile(
      `/analytics/export.csv${buildAnalyticsSearchParams(params)}`,
      'rag-usage-report.csv'
    ),

  // Auth
  getAuthStatus: () => requestJson<AuthStatus>('/auth/status'),
  setupAdmin: (data: { username: string; password: string }) =>
    requestJson<CurrentUser>('/auth/setup', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  login: (data: { username: string; password: string }) =>
    requestJson<CurrentUser>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  logout: () => requestJson<void>('/auth/logout', { method: 'POST' }),
  changePassword: (data: { current_password: string; new_password: string }) =>
    requestJson<void>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Users
  listUsers: () => requestJson<UserItem[]>('/users'),
  createUser: (data: {
    username: string;
    password: string;
    permissions: PermissionKey[];
    is_active?: boolean;
  }) =>
    requestJson<UserItem>('/users', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateUser: (
    id: string,
    data: {
      password?: string;
      permissions?: PermissionKey[];
      is_active?: boolean;
    }
  ) =>
    requestJson<UserItem>(`/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteUser: (id: string) =>
    requestJson<void>(`/users/${id}`, { method: 'DELETE' }),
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
    no_context_refusal?: boolean;
  }) => void;
  onCitations?: (data: { citations: unknown[] }) => void;
  onToken?: (data: { delta: string }) => void;
  onDone?: (data: {
    message_id: string;
    latency_ms: number;
    token_usage: Record<string, unknown> | null;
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
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...buildAdminHeaders() },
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      handlers.onError?.({ detail: 'Received malformed SSE event payload.' });
      return;
    }
    if (eventName === 'meta') handlers.onMeta?.(parsed as Parameters<NonNullable<SSEHandlers['onMeta']>>[0]);
    else if (eventName === 'citations') handlers.onCitations?.(parsed as { citations: unknown[] });
    else if (eventName === 'token') handlers.onToken?.(parsed as { delta: string });
    else if (eventName === 'done') handlers.onDone?.(parsed as Parameters<NonNullable<SSEHandlers['onDone']>>[0]);
    else if (eventName === 'error') handlers.onError?.(parsed as { detail: string });
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const frame = buffer.slice(0, sepIdx).trim();
      buffer = buffer.slice(sepIdx + 2);
      if (frame) dispatchFrame(frame);
      sepIdx = buffer.indexOf('\n\n');
    }
  }
  const trailing = buffer.trim();
  if (trailing) dispatchFrame(trailing);
}
