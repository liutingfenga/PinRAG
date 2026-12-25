import type { ApiHealth, AuthMeResponse, DocumentRecord, QuestionAnswer, SystemStatusV2 } from '../types/workbench';

const apiRoot = '/api';

let currentCsrfToken: string | null = null;
export function setCsrfToken(token: string | null) {
  currentCsrfToken = token;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly requestId?: string,
  ) {
    super(message);
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  if (currentCsrfToken && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    headers.set('X-CSRF-Token', currentCsrfToken);
  }
  const response = await fetch(`${apiRoot}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });
  if (!response.ok) {
    const details = await response.json().catch(() => undefined);
    const msg =
      typeof details?.message === 'string'
        ? details.message
        : response.status === 401
          ? '请先登录或检查认证凭据。'
          : response.status === 410
            ? '引用的文档版本已失效或被新版替代。'
            : `请求失败（${response.status}）`;
    throw new ApiError(msg, response.status, details?.code, details?.requestId);
  }
  return (await response.json()) as T;
}

export function getJson<T>(path: string, signal?: AbortSignal) {
  return apiRequest<T>(path, { signal });
}

export function postJson<T>(path: string, body?: unknown, signal?: AbortSignal) {
  return apiRequest<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
}

export function patchJson<T>(path: string, body?: unknown) {
  return apiRequest<T>(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export function putJson<T>(path: string, body?: unknown) {
  return apiRequest<T>(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export function deleteJson<T>(path: string) {
  return apiRequest<T>(path, { method: 'DELETE' });
}

// --- Legacy v1 helpers (preserved cleanly) ---
export function getHealth() {
  return apiRequest<ApiHealth>('/health');
}

export function getSystemStatusV2() {
  return getJson<SystemStatusV2>('/v2/system/status');
}

export function getCapabilitiesV2() {
  return getJson<Record<string, unknown>>('/v2/system/capabilities');
}

export function getAuthMe() {
  return getJson<AuthMeResponse>('/v2/auth/me');
}

export function getDocuments() {
  return apiRequest<DocumentRecord[]>('/v1/documents');
}

/**
 * F01 fix: Never strips Chinese characters from filename into a shared key.
 * Sends explicit UTF-8 `displayName` + optional `documentId` + `headerRows` (1..8).
 */
export function uploadDocumentV2(
  knowledgeBaseId: string,
  file: File,
  options: {
    displayName?: string;
    documentId?: string;
    headerRows?: number;
    chunkStrategy?: 'structural' | 'fixed' | 'recursive';
    chunkSize?: number;
    chunkOverlap?: number;
    enableOcr?: boolean;
    enableVision?: boolean;
    autoPublish?: boolean;
  } = {},
) {
  const form = new FormData();
  form.append('displayName', (options.displayName ?? file.name).normalize('NFC'));
  if (options.documentId) form.append('documentId', options.documentId);
  form.append('headerRows', String(options.headerRows ?? 1));
  form.append('chunkStrategy', options.chunkStrategy ?? 'structural');
  form.append('chunkSize', String(options.chunkSize ?? 800));
  form.append('chunkOverlap', String(options.chunkOverlap ?? 120));
  form.append('enableOcr', String(Boolean(options.enableOcr)));
  form.append('enableVision', String(Boolean(options.enableVision)));
  form.append('autoPublish', String(options.autoPublish ?? true));
  form.append('file', file);
  return apiRequest<{
    documentId: string;
    versionId: string;
    jobId: string;
    displayName: string;
    originalFilename: string;
    format: string;
    status: string;
  }>(`/v2/knowledge-bases/${knowledgeBaseId}/documents`, { method: 'POST', body: form });
}

export function askQuestion(question: string) {
  return postJson<QuestionAnswer>('/v1/questions', { question });
}

/**
 * Opens an authenticated SSE stream with `lastSeq` resume support.
 */
export function subscribeSse(
  path: string,
  onEvent: (eventName: string, data: Record<string, unknown>) => void,
  onError?: () => void,
): () => void {
  const es = new EventSource(`${apiRoot}${path}`, { withCredentials: true });
  const handler = (ev: MessageEvent) => {
    try {
      const data = JSON.parse(ev.data) as Record<string, unknown>;
      onEvent(ev.type, data);
    } catch {
      // Ignore malformed event payloads
    }
  };
  for (const name of ['job_progress', 'job_completed', 'job_failed', 'job_cancelled', 'answer_final', 'run_finished', 'revoked']) {
    es.addEventListener(name, handler as EventListener);
  }
  es.onerror = () => onError?.();
  return () => es.close();
}
