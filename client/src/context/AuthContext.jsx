import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, onPermVersion, session } from '../services/api';

const AuthContext = createContext(null);

/**
 * Session of the user. The ONLY source of role, permissions and menu modules is GET /auth/me, computed by the server
 * from the current database state (the JWT only carries identity; localStorage only keeps the token and, for the
 * SUPER_ADMIN, the selected complex). /auth/me is requested:
 *   - on every app load / browser refresh and after every login;
 *   - when the permissions fingerprint of any API response (X-Perm-Version) differs from the current one
 *     (role edited, permission granted/revoked, role reassigned) → the menu and the route guards rebuild by themselves;
 *   - after a 403 (a permission may have been revoked) and when the tab becomes visible again (at most once a minute).
 */
const FOCUS_REFRESH_MS = 60_000;

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [complex, setComplexState] = useState(session.getComplex());
  const [loading, setLoading] = useState(Boolean(session.getToken()));
  const userRef = useRef(null);
  userRef.current = user;
  const inflight = useRef(null);
  const lastRefresh = useRef(0);

  /** Reloads the current user (role, permissions, modules). Concurrent calls share one request. */
  const refreshMe = useCallback(() => {
    if (!session.getToken()) return Promise.resolve(null);
    if (inflight.current) return inflight.current;
    inflight.current = api.get('/auth/me', { headers: { 'Cache-Control': 'no-cache' } })
      .then(({ data }) => { setUser(data); lastRefresh.current = Date.now(); return data; })
      .finally(() => { inflight.current = null; });
    return inflight.current;
  }, []);

  useEffect(() => {
    if (!session.getToken()) return;
    refreshMe().catch(() => session.setToken(null)).finally(() => setLoading(false));
  }, [refreshMe]);

  // Permissions changed on the server → refresh (header on every response, or a 403)
  useEffect(() => onPermVersion((version, reason) => {
    const current = userRef.current;
    if (!current) return;
    if (reason === 'header' && version === current.permisos_version) return;
    if (reason === 'forbidden' && Date.now() - lastRefresh.current < 5000) return; // just refreshed: a real 403
    refreshMe().catch(() => {});
  }), [refreshMe]);

  // Tab visible again after a while → revalidate (covers changes while no request was made)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && userRef.current && Date.now() - lastRefresh.current > FOCUS_REFRESH_MS) refreshMe().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshMe]);

  const login = useCallback(async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password });
    session.setToken(data.token);
    session.setComplex(null);
    setComplexState(null);
    return refreshMe(); // permissions/modules always from /auth/me, never from the login response
  }, [refreshMe]);

  const logout = useCallback(() => {
    session.setToken(null);
    session.setComplex(null);
    setComplexState(null);
    setUser(null);
  }, []);

  /** SUPER_ADMIN: entrar/salir de un complejo para operarlo. */
  const selectComplex = useCallback((c) => {
    session.setComplex(c);
    setComplexState(c);
  }, []);

  const activeComplex = user?.rol === 'SUPER_ADMIN' ? complex : user ? { id: user.complex_id, nombre: user.complex_nombre, importacion_articulos: Boolean(user.importacion_articulos) } : null;

  /** Permisos efectivos calculados por el servidor (/auth/me → permisos). Única fuente de verdad. */
  const can = useCallback((perm) => Boolean(user?.permisos?.includes(perm)), [user]);

  /**
   * Menu modules available NOW (server list) for the active complex: feature flags of the complex and, for the
   * SUPER_ADMIN, complex modules only once a complex is selected.
   */
  const modules = useMemo(() => (user?.modulos || []).filter((m) => (!m.feature || activeComplex?.[m.feature]) && (!m.complejo || activeComplex?.id)),
    [user, activeComplex]);
  const hasModule = useCallback((key) => modules.some((m) => m.key === key), [modules]);

  const value = useMemo(
    () => ({ user, loading, login, logout, activeComplex, selectComplex, can, modules, hasModule, refreshMe }),
    [user, loading, login, logout, activeComplex, selectComplex, can, modules, hasModule, refreshMe],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

/** Base path of the complex screens for the user's scope: administrators /app, depot staff /picking. */
export const scopeBase = (user) => (user?.rol === 'OPERARIO' ? '/picking' : '/app');

export const homeFor = (user) => ({
  SUPER_ADMIN: '/super',
  ADMIN_COMPLEJO: '/app',
  OPERARIO: '/picking',
  CLIENTE: '/shop',
  PUNTO_VENTA: '/pv',
}[user?.rol] || '/login');
