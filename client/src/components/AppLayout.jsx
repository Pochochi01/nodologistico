import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import Icon from './Icon';
import Logo from './Logo';
import PasswordModal from './PasswordModal';
import { useAuth } from '../context/AuthContext';

/**
 * The menu is built ONLY from the modules returned by /auth/me (server/src/services/modules.js), computed from the
 * current role and permissions in the database. No hardcoded list: what the server does not return is not shown,
 * and the route guards (App.jsx) use the same list, so it cannot be opened by URL either.
 */
export default function AppLayout() {
  const { user, logout, activeComplex, selectComplex, modules } = useAuth();
  const [open, setOpen] = useState(false);
  const [pwd, setPwd] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setOpen(false), [loc.pathname]);

  const isSuper = user.rol === 'SUPER_ADMIN';
  // Server modules already filtered by the active complex (feature flags; SUPER_ADMIN: complex modules once inside one)
  const items = modules;

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="px-5 py-5"><Logo /></div>
      {activeComplex?.nombre && (
        <div className="mx-3 mb-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
          <p className="text-[11px] uppercase tracking-wider text-slate-500">Complejo</p>
          <p className="truncate text-sm font-semibold text-white">{activeComplex.nombre}</p>
          {isSuper && (
            <button onClick={() => { selectComplex(null); nav('/super'); }} className="mt-1 text-xs text-brand-400 hover:text-brand-300">Salir del complejo</button>
          )}
        </div>
      )}
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3" aria-label="Principal">
        {items.map((it, i) => (
          <NavLink
            key={it.key}
            to={it.to}
            end={it.end}
            className={({ isActive }) => `flex min-h-[44px] items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors duration-150 ${
              isActive ? 'bg-brand-400/10 text-brand-300' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
            } ${isSuper && it.complejo && !items[i - 1]?.complejo ? 'mt-4' : ''}`}
          >
            <Icon name={it.icon} />{it.label}
          </NavLink>
        ))}
      </nav>
      <div className="border-t border-white/[0.06] p-3">
        <div className="flex items-center gap-3 rounded-xl px-2 py-2">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand-400 to-violet-400 text-sm font-bold text-ink-950">
            {user.nombre?.[0]}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-white">{user.nombre}</p>
            <p className="truncate text-xs text-slate-500">{user.canal_nombre || user.pos_nombre || user.rol.replace('_', ' ').toLowerCase()}</p>
          </div>
          <button onClick={() => setPwd(true)} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Cambiar mi contraseña" title="Cambiar mi contraseña">
            <Icon name="key" />
          </button>
          <button onClick={() => { logout(); nav('/'); }} className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Cerrar sesión" title="Cerrar sesión">
            <Icon name="logout" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-white/[0.06] bg-ink-900 lg:block">{sidebar}</aside>

      {/* Drawer móvil */}
      <div className={`fixed inset-0 z-40 lg:hidden ${open ? '' : 'pointer-events-none'}`}>
        <div className={`absolute inset-0 bg-ink-950/70 transition-opacity duration-200 ${open ? 'opacity-100' : 'opacity-0'}`} onClick={() => setOpen(false)} />
        <aside className={`absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-white/10 bg-ink-900 transition-transform duration-300 ease-drawer ${open ? 'translate-x-0' : '-translate-x-full'}`}>
          {sidebar}
        </aside>
      </div>

      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-white/[0.06] bg-ink-950/80 px-4 backdrop-blur lg:hidden" style={{ paddingTop: 'env(safe-area-inset-top)', boxSizing: 'content-box' }}>
        <button onClick={() => setOpen(true)} className="-ml-2 rounded-lg p-2.5 text-slate-300 hover:bg-white/5" aria-label="Abrir menú"><Icon name="menu" /></button>
        <Logo className="text-sm" />
        <span className="w-10" />
      </header>

      <main className="mx-auto max-w-7xl px-4 py-4 sm:px-6 sm:py-6 lg:px-10 lg:py-10">
        <Outlet />
      </main>
      {pwd && <PasswordModal onClose={() => setPwd(false)} />}
    </div>
  );
}
