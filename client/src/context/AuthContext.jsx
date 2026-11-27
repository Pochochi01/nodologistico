import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, session } from '../services/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [complex, setComplexState] = useState(session.getComplex());
  const [loading, setLoading] = useState(Boolean(session.getToken()));

  useEffect(() => {
    if (!session.getToken()) return;
    api.get('/auth/me')
      .then(({ data }) => setUser(data))
      .catch(() => session.setToken(null))
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password });
    session.setToken(data.token);
    session.setComplex(null);
    setComplexState(null);
    const me = await api.get('/auth/me');
    setUser(me.data);
    return me.data;
  }, []);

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

  const value = useMemo(
    () => ({ user, loading, login, logout, activeComplex, selectComplex, can }),
    [user, loading, login, logout, activeComplex, selectComplex, can],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

export const homeFor = (user) => ({
  SUPER_ADMIN: '/super',
  ADMIN_COMPLEJO: '/app',
  OPERARIO: '/picking',
  CLIENTE: '/shop',
  PUNTO_VENTA: '/pv',
}[user?.rol] || '/login');
