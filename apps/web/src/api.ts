const TOKEN_KEY = 'atendimento.token';

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(t: string | null) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* modo privado */ }
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string,
              readonly issues?: { path: string; message: string }[]) { super(message); }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const isForm = opts.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
  });
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    window.dispatchEvent(new Event('auth:logout'));
  }
  const json = await res.json().catch(() => ({}));
  if (res.status === 413) throw new ApiError('Arquivo grande demais', 413);
  if (!res.ok) {
    const msg = json?.message ?? json?.issues?.[0]?.message ?? `Erro ${res.status}`;
    throw new ApiError(typeof msg === 'string' ? msg : 'Erro inesperado', res.status, json?.code, json?.issues);
  }
  return json as T;
}
