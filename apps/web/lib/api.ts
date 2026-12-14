import type { Problem } from '@funnel-lab/contracts';

/** Error carrying the API's RFC 9457 problem, so UI can show field issues and react to 401/409. */
export class ApiError extends Error {
  constructor(public readonly problem: Problem) {
    super(problem.detail ?? problem.title);
  }
  get status() {
    return this.problem.status;
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: 'same-origin',
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const problem: Problem = data && typeof data === 'object' && 'status' in data ? data : { type: 'about:blank', title: res.statusText, status: res.status };
    // A 401 on an admin page means the session expired: go to sign-in. On the sign-in pages themselves
    // (e.g. an already used link on /admin/verify) the page shows the error instead of bouncing silently.
    const onAuthPage = typeof window !== 'undefined' && /^\/admin\/(login|verify|register)/.test(window.location.pathname);
    if (res.status === 401 && typeof window !== 'undefined' && !onAuthPage) {
      window.location.assign(`/admin/login?next=${encodeURIComponent(window.location.pathname)}`);
    }
    throw new ApiError(problem);
  }
  return data as T;
}
