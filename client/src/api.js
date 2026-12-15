/**
 * Fetch wrapper with automatic access-token handling and single-flight
 * refresh-token rotation (mirrors the server's rotation + reuse detection).
 */
const API_BASE = ''; // same-origin; Vite proxies /api to the backend

let accessToken = null;
let refreshToken = typeof localStorage !== 'undefined' ? localStorage.getItem('refreshToken') : null;
let refreshPromise = null;

export function setTokens({ accessToken: at, refreshToken: rt }) {
  if (at) accessToken = at;
  if (rt !== undefined) {
    refreshToken = rt;
    if (rt) localStorage.setItem('refreshToken', rt);
    else localStorage.removeItem('refreshToken');
  }
}

export function clearTokens() {
  accessToken = null;
  refreshToken = null;
  localStorage.removeItem('refreshToken');
}

export function getAccessToken() {
  return accessToken;
}

async function tryRefresh() {
  if (!refreshToken) return false;
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });
        if (!res.ok) {
          clearTokens();
          return false;
        }
        const data = await res.json();
        setTokens(data);
        return true;
      } catch {
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

async function request(path, { method = 'GET', body, headers = {}, raw = false, retry = true } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401 && retry && refreshToken) {
    const ok = await tryRefresh();
    if (ok) return request(path, { method, body, headers, raw, retry: false });
    clearTokens();
    const err = new Error('Session expired');
    err.status = 401;
    throw err;
  }

  if (raw) {
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    err.details = data?.details;
    throw err;
  }
  return data;
}

export const api = {
  get: (path, opts) => request(path, opts),
  post: (path, body, opts) => request(path, { ...opts, method: 'POST', body }),
  put: (path, body, opts) => request(path, { ...opts, method: 'PUT', body }),
  patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body }),
  del: (path, opts) => request(path, { ...opts, method: 'DELETE' }),
  /** Fetch a private binary (media) as a blob URL. */
  async blobUrl(path) {
    const res = await request(path, { raw: true });
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
};

export default api;
