import axios from 'axios';

const TOKEN_KEY = 'nl_token';
const COMPLEX_KEY = 'nl_complex';

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };

export const session = {
  getToken: () => safe(() => localStorage.getItem(TOKEN_KEY)),
  setToken: (t) => safe(() => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY))),
  /** Complejo seleccionado por el SUPER_ADMIN para operar como tenant. */
  getComplex: () => safe(() => JSON.parse(localStorage.getItem(COMPLEX_KEY))),
  setComplex: (c) => safe(() => (c ? localStorage.setItem(COMPLEX_KEY, JSON.stringify(c)) : localStorage.removeItem(COMPLEX_KEY))),
};

export const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || '/api', timeout: 20000 });

// Request: adjunta JWT y, para SUPER_ADMIN, el tenant seleccionado
api.interceptors.request.use((config) => {
  const token = session.getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  const complex = session.getComplex();
  if (complex?.id) config.headers['X-Complex-Id'] = complex.id;
  return config;
});

// Response: normaliza errores y cierra sesión ante 401
const listeners = new Set();
export const onApiError = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

/**
 * Permissions fingerprint (header X-Perm-Version, see server/src/services/modules.js). Every authenticated response
 * carries the CURRENT one; AuthContext compares it with the one of its /auth/me and refreshes when they differ.
 */
const permListeners = new Set();
export const onPermVersion = (fn) => { permListeners.add(fn); return () => permListeners.delete(fn); };
const notifyPerm = (version, reason) => permListeners.forEach((fn) => fn(version, reason));

api.interceptors.response.use(
  (res) => {
    const v = res.headers?.['x-perm-version'];
    if (v) notifyPerm(v, 'header');
    return res;
  },
  async (error) => {
    // File downloads (responseType 'blob'): the JSON error body arrives as a Blob
    if (error.response?.data instanceof Blob && error.response.data.type?.includes('json')) {
      try { error.response.data = JSON.parse(await error.response.data.text()); } catch { /* keep the generic message */ }
    }
    // Cancelled request (AbortController): not an error; no toasts or listeners
    if (axios.isCancel(error)) return Promise.reject(Object.assign(new Error('Solicitud cancelada'), { canceled: true }));
    const status = error.response?.status;
    const message = error.response?.data?.error
      || (error.code === 'ECONNABORTED' ? 'El servidor tardó demasiado en responder' : null)
      || (!error.response ? 'No hay conexión con el servidor' : 'Error inesperado');
    const normalized = Object.assign(new Error(message), { status, details: error.response?.data?.details });
    // 403: the permissions may have changed (revoked) → let AuthContext revalidate the session
    if (status === 403) notifyPerm(error.response?.headers?.['x-perm-version'] || null, 'forbidden');
    // The complex was blocked (debt, suspension, deactivation) while this session was open: the server refuses every
    // request from now on → back to the login, which shows the explanatory modal
    if (status === 403 && normalized.details?.code === 'COMPLEX_BLOCKED' && !error.config?.url?.includes('/auth/login')) {
      session.setToken(null);
      session.setComplex(null);
      if (!location.pathname.startsWith('/login')) location.assign(`/login?bloqueo=${encodeURIComponent(normalized.details.motivo || '')}`);
      return Promise.reject(normalized);
    }
    if (status === 401 && !error.config?.url?.includes('/auth/login')) {
      session.setToken(null);
      session.setComplex(null);
      if (!location.pathname.startsWith('/login')) location.assign('/login?expired=1');
    }
    listeners.forEach((fn) => fn(normalized, error.config));
    return Promise.reject(normalized);
  },
);

/** URL del stream SSE de eventos del complejo (EventSource no admite headers). */
export function eventsStreamUrl() {
  const base = import.meta.env.VITE_API_URL || '/api';
  const p = new URLSearchParams({ token: session.getToken() || '' });
  const complex = session.getComplex();
  if (complex?.id) p.set('complex_id', complex.id);
  return `${base}/events/stream?${p}`;
}
