import type {
  ApiErrorResponse,
  AuthUser,
  ClassConfig,
  ClassInput,
  ClassUpdateInput,
  HealthResponse,
  SystemDataSummary,
  SystemResetResult,
} from '../../../shared/src/contracts.js';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, message: string, code = 'ERROR', details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let unauthorizedListener: (() => void) | null = null;

export function onUnauthorized(listener: (() => void) | null): void {
  unauthorizedListener = listener;
}

export function notifyUnauthorized(): void {
  if (unauthorizedListener) {
    unauthorizedListener();
  }
}

export interface ApiFetchInit extends RequestInit {
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 45_000;

function resolveTimeoutMs(url: string, override?: number): number {
  if (typeof override === 'number' && override > 0) {
    return override;
  }
  const path = url.split('?')[0];
  if (path.endsWith('/api/zalo/qr') || path.endsWith('/api/excel/upload')) {
    return LONG_TIMEOUT_MS;
  }
  return DEFAULT_TIMEOUT_MS;
}

export async function apiFetch<T>(url: string, init: ApiFetchInit = {}): Promise<T> {
  const { timeoutMs, signal: externalSignal, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers);
  const hasBody = fetchInit.body !== undefined && fetchInit.body !== null;
  const isFormData = typeof FormData !== 'undefined' && fetchInit.body instanceof FormData;
  if (hasBody && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const effectiveTimeoutMs = resolveTimeoutMs(url, timeoutMs);
  const controller = new AbortController();
  let timedOut = false;

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, effectiveTimeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...fetchInit,
      headers,
      credentials: 'include',
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const seconds = Math.round(effectiveTimeoutMs / 1000);
      throw new ApiError(
        408,
        `Yêu cầu quá thời gian chờ (${seconds} giây). Vui lòng thử lại.`,
        'TIMEOUT',
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (res.status === 401) {
    const data = (await res.json().catch(() => ({}))) as Partial<ApiErrorResponse>;
    if (unauthorizedListener && !url.endsWith('/api/auth/login') && !url.endsWith('/api/auth/me')) {
      unauthorizedListener();
    }
    throw new ApiError(401, data.error || 'Phiên đăng nhập đã hết hạn.', data.code || 'UNAUTHORIZED', data.details);
  }

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Partial<ApiErrorResponse>;
    throw new ApiError(res.status, data.error || `Yêu cầu thất bại (${res.status}).`, data.code || 'ERROR', data.details);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const authApi = {
  health: () => apiFetch<HealthResponse>('/api/health'),
  me: () => apiFetch<{ user: AuthUser }>('/api/auth/me'),
  login: (username: string, password: string) =>
    apiFetch<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () =>
    apiFetch<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),
};

export const classesApi = {
  list: () => apiFetch<{ classes: ClassConfig[] }>('/api/classes'),
  create: (input: ClassInput) =>
    apiFetch<{ class: ClassConfig }>('/api/classes', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  update: (id: number, input: ClassUpdateInput) =>
    apiFetch<{ class: ClassConfig }>(`/api/classes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  remove: (id: number, force = false) =>
    apiFetch<{ ok: boolean; id: number; deletedLessons?: number }>(
      `/api/classes/${id}${force ? '?force=true' : ''}`,
      {
        method: 'DELETE',
      },
    ),
  removeAll: () =>
    apiFetch<{ ok: boolean; deletedClasses: number; deletedLessons: number }>(
      '/api/classes?confirm=true',
      {
        method: 'DELETE',
      },
    ),
};

export const lessonsApi = {
  remove: (id: number) =>
    apiFetch<{ ok: boolean; id: number }>(`/api/lessons/${id}`, {
      method: 'DELETE',
    }),
  removeCompleted: () =>
    apiFetch<{ ok: boolean; scope: 'completed'; deletedLessons: number }>(
      '/api/lessons?scope=completed',
      {
        method: 'DELETE',
      },
    ),
  removeAll: () =>
    apiFetch<{ ok: boolean; scope: 'all'; deletedLessons: number }>('/api/lessons?scope=all', {
      method: 'DELETE',
    }),
  reopenDryRun: (id: number) =>
    apiFetch<{ lesson: import('../../../shared/src/contracts.js').Lesson }>(
      `/api/lessons/${id}/reopen-dry-run`,
      {
        method: 'POST',
      },
    ),
};

export const systemApi = {
  summary: () => apiFetch<{ summary: SystemDataSummary }>('/api/system/summary'),
  reset: (options: { confirm: true; resetZaloProfile?: boolean }) =>
    apiFetch<SystemResetResult>('/api/system/reset', {
      method: 'POST',
      body: JSON.stringify(options),
    }),
  clearLogs: () =>
    apiFetch<{ ok: boolean; deletedLogs: number; deletedScreenshots: number }>('/api/zalo/logs', {
      method: 'DELETE',
    }),
};
