import type {
  ApiErrorResponse,
  AuthUser,
  ClassConfig,
  ClassInput,
  ClassUpdateInput,
  HealthResponse,
} from '../../../shared/src/contracts.js';

import { handleDemoFetch, isStaticDemoMode } from './demoBackend.js';

export function rawFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (isStaticDemoMode()) {
    return handleDemoFetch(url, init);
  }
  return fetch(url, init);
}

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

export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const hasBody = init.body !== undefined && init.body !== null;
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (hasBody && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await rawFetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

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
  remove: (id: number) =>
    apiFetch<{ ok: boolean; id: number }>(`/api/classes/${id}`, {
      method: 'DELETE',
    }),
};
