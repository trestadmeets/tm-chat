'use client';
import type { SessionInfo } from '@tm/shared';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

let csrfToken: string | null = null;
export const setCsrfToken = (t: string | null) => { csrfToken = t; };

/** Alla anrop går via /api (samma ursprung). Cookien skickas automatiskt; CSRF-token läggs på muterande anrop. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    if (csrfToken) headers['x-csrf-token'] = csrfToken;
    body = JSON.stringify(init.body ?? {});
  }
  const res = await fetch(`/api${path}`, { method, headers, body, credentials: 'same-origin' });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiError(res.status, data?.error ?? 'okant', data?.message ?? 'Något gick fel. Försök igen.', data?.details);
  }
  return data as T;
}

export async function fetchSession(): Promise<SessionInfo | null> {
  try {
    const s = await api<SessionInfo>('/auth/session');
    setCsrfToken(s.csrfToken);
    return s;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      setCsrfToken(null);
      return null;
    }
    throw e;
  }
}
