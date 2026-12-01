import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import Icon from './Icon';
import Logo from './Logo';
import PasswordModal from './PasswordModal';
import { useAuth } from '../context/AuthContext';

const NAV = {
  SUPER_ADMIN: [
    { to: '/super', icon: 'building', label: 'Complejos', end: true },
  ],
  ADMIN_COMPLEJO: [
    { to: '/app', icon: 'grid', label: 'Panel', end: true },
    { to: '/app/pos', icon: 'store', label: 'POS' },
    { to: '/app/gastos', icon: 'tag', label: 'Caja → Gastos', perm: 'gastos.gestionar' },
    { to: '/app/ventas', icon: 'tag', label: 'Ventas' },
    { to: '/app/clientes-pos', icon: 'users', label: 'Clientes y cta. cte.' },
    { to: '/app/catalogo', icon: 'layers', label: 'Catálogo digital' },
    { to: '/app/pedidos', icon: 'cart', label: 'Pedidos clientes' },
    { to: '/app/transferencias', icon: 'truck', label: 'Transferencias' },
    { to: '/app/reposicion', icon: 'refresh', label: 'Reposición a PV' },
    { to: '/app/puntos-venta', icon: 'building', label: 'Puntos de venta' },
    { to: '/app/control-operativo', icon: 'check', label: 'Control operativo' },
    { to: '/app/stock', icon: 'layers', label: 'Stock y lotes' },
    { to: '/app/recepcion', icon: 'inbox', label: 'Recepción' },
    { to: '/app/movimientos', icon: 'arrow', label: 'Movimientos' },
    { to: '/app/racks', icon: 'grid', label: 'Racks' },
    { to: '/app/logistica', icon: 'layers', label: 'Panel logístico' },
    { to: '/app/reabastecimiento', icon: 'refresh', label: 'Reabastecer ubicaciones' },
    { to: '/app/productos', icon: 'box', label: 'Productos' },
    { to: '/app/importar-articulos', icon: 'inbox', label: 'Importar artículos', feature: 'importacion_articulos' },
    { to: '/app/precios', icon: 'tag', label: 'Precios y canales' },
    { to: '/app/proveedores', icon: 'store', label: 'Proveedores' },
    { to: '/app/usuarios', icon: 'users', label: 'Usuarios' },
    { to: '/app/roles', icon: 'users', label: 'Roles y permisos' },
    { to: '/app/configuracion', icon: 'refresh', label: 'Configuración' },
    { to: '/app/autorizaciones', icon: 'check', label: 'Códigos de autorización' },
  ],
  OPERARIO: [
    { to: '/picking', icon: 'scan', label: 'Picking', end: true },
    { to: '/picking/transferencias', icon: 'truck', label: 'Transferencias' },
    { to: '/picking/reposicion', icon: 'refresh', label: 'Reposición a PV' },
    { to: '/picking/recepcion', icon: 'inbox', label: 'Recepción' },
    { to: '/picking/stock', icon: 'layers', label: 'Stock' },
    { to: '/picking/racks', icon: 'grid', label: 'Racks' },
    { to: '/picking/reabastecimiento', icon: 'refresh', label: 'Reabastecer ubicaciones' },
    { to: '/picking/logistica', icon: 'layers', label: 'Panel logístico' },
  ],
  PUNTO_VENTA: [
    { to: '/pv', icon: 'grid', label: 'Panel', end: true },
    { to: '/pv/pos', icon: 'store', label: 'POS' },
    { to: '/pv/gastos', icon: 'tag', label: 'Caja → Gastos', perm: 'gastos.gestionar' },
    { to: '/pv/ventas', icon: 'tag', label: 'Ventas' },
    { to: '/pv/clientes', icon: 'users', label: 'Clientes y cta. cte.' },
    { to: '/pv/pedidos', icon: 'truck', label: 'Pedidos y recepciones' },
    { to: '/pv/nuestros-productos', icon: 'cart', label: 'Nuestros productos' },
    { to: '/pv/stock', icon: 'layers', label: 'Mi stock' },
    { to: '/pv/movimientos', icon: 'arrow', label: 'Movimientos' },
  ],
  CLIENTE: [
    { to: '/shop', icon: 'store', label: 'Catálogo', end: true },
    { to: '/shop/pedidos', icon: 'cart', label: 'Mis pedidos' },
  ],
};

export default function AppLayout() {
  const { user, logout, activeComplex, selectComplex, can } = useAuth();
  const [open, setOpen] = useState(false);
  const [pwd, setPwd] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setOpen(false), [loc.pathname]);

  const isSuper = user.rol === 'SUPER_ADMIN';
  // El SUPER_ADMIN que entró a un complejo ve también el menú de administración del complejo
  const all = isSuper && activeComplex ? [...NAV.SUPER_ADMIN, ...NAV.ADMIN_COMPLEJO] : NAV[user.rol];
  // Funciones habilitadas solo para algunos complejos (p. ej. importación de artículos)
  // ...and items that require a permission (e.g. Control operativo: rendiciones.ver)
  const items = all.filter((it) => (!it.feature || activeComplex?.[it.feature]) && (!it.perm || can(it.perm)));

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
            key={it.to}
            to={it.to}
            end={it.end}
            className={({ isActive }) => `flex min-h-[44px] items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors duration-150 ${
              isActive ? 'bg-brand-400/10 text-brand-300' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
            } ${isSuper && activeComplex && i === 1 ? 'mt-4' : ''}`}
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
