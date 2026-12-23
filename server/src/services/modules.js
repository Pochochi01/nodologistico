import crypto from 'node:crypto';

/**
 * SINGLE registry of the application modules (menu + route guards + permission required to open them).
 *
 * The client builds the side menu and protects its routes ONLY from what /auth/me returns (modulesFor), which is
 * computed on every call from the CURRENT database state (users.rol scope + role_id + role_permissions).
 * Nothing about permissions lives in the JWT or in localStorage.
 *
 *   key     stable identifier (the client route guard uses it: <Guard module="...">)
 *   perms   any-of: the module is visible/openable if the user has at least one; null = every user of that scope
 *           (home pages and modules that by business rule belong to the whole scope, e.g. Control operativo → every admin)
 *   to      path per scope (ADMIN_COMPLEJO also applies to SUPER_ADMIN inside a complex)
 *   feature complex flag required (e.g. importacion_articulos)
 *
 * The backend enforces the same permissions on the endpoints of each module (routes/index.js): what is not in the
 * menu cannot be used through the API either. Order = order of the menu.
 */
export const MODULES = [
  { key: 'complejos', label: 'Complejos', icon: 'building', perms: null, to: { SUPER_ADMIN: '/super' }, end: true },
  // Subscriptions of the complexes + Mercado Pago (migration 028): platform owner only; each complex admin sees its own
  { key: 'suscripciones', label: 'Suscripciones', icon: 'tag', perms: null, to: { SUPER_ADMIN: '/super/suscripciones' } },
  { key: 'mi-suscripcion', label: 'Mi suscripción', icon: 'tag', perms: null, scopeOnly: true, to: { ADMIN_COMPLEJO: '/app/mi-suscripcion' } },
  // ---- home pages (always visible: they are the landing route of each scope)
  { key: 'panel', label: 'Panel', icon: 'grid', perms: null, to: { ADMIN_COMPLEJO: '/app', PUNTO_VENTA: '/pv' }, end: true },
  { key: 'picking', label: 'Picking', icon: 'scan', perms: null, to: { OPERARIO: '/picking' }, end: true },
  { key: 'shop', label: 'Catálogo', icon: 'store', perms: null, to: { CLIENTE: '/shop' }, end: true },
  { key: 'mis-pedidos', label: 'Mis pedidos', icon: 'cart', perms: null, to: { CLIENTE: '/shop/pedidos' } },
  // ---- sales / POS
  { key: 'pos', label: 'POS', icon: 'store', perms: ['ventas.crear', 'caja.operar'], to: { ADMIN_COMPLEJO: '/app/pos', PUNTO_VENTA: '/pv/pos' } },
  { key: 'gastos', label: 'Caja → Gastos', icon: 'tag', perms: ['gastos.gestionar'], to: { ADMIN_COMPLEJO: '/app/gastos', PUNTO_VENTA: '/pv/gastos' } },
  { key: 'ventas', label: 'Ventas', icon: 'tag', perms: ['ventas.ver', 'ventas.crear'], to: { ADMIN_COMPLEJO: '/app/ventas', PUNTO_VENTA: '/pv/ventas' } },
  { key: 'clientes-pos', label: 'Clientes y cta. cte.', icon: 'users', perms: ['clientes.crear', 'clientes.editar', 'pagos.gestionar', 'ventas.ver'], to: { ADMIN_COMPLEJO: '/app/clientes-pos', PUNTO_VENTA: '/pv/clientes' } },
  { key: 'catalogo', label: 'Catálogo digital', icon: 'layers', perms: ['catalogo.gestionar'], to: { ADMIN_COMPLEJO: '/app/catalogo' } },
  { key: 'pedidos', label: 'Pedidos clientes', icon: 'cart', perms: ['pedidos.ver'], to: { ADMIN_COMPLEJO: '/app/pedidos' } },
  // ---- supply depot ⇄ points of sale
  { key: 'transferencias', label: 'Transferencias', icon: 'truck', perms: ['transfers.view_all', 'transfers.view_own'], to: { ADMIN_COMPLEJO: '/app/transferencias', OPERARIO: '/picking/transferencias' } },
  { key: 'pv-pedidos', label: 'Pedidos y recepciones', icon: 'truck', perms: ['transfers.view_own', 'transfers.view_all'], to: { PUNTO_VENTA: '/pv/pedidos' } },
  { key: 'reposicion', label: 'Reposición a PV', icon: 'refresh', perms: ['replenishment.suggestions', 'transfers.replenish'], to: { ADMIN_COMPLEJO: '/app/reposicion', OPERARIO: '/picking/reposicion' } },
  { key: 'puntos-venta', label: 'Puntos de venta', icon: 'building', perms: ['pos.stock.view'], to: { ADMIN_COMPLEJO: '/app/puntos-venta' } },
  { key: 'nuestros-productos', label: 'Nuestros productos', icon: 'cart', perms: ['pos.stock.view'], to: { PUNTO_VENTA: '/pv/nuestros-productos' } },
  { key: 'pv-stock', label: 'Mi stock', icon: 'layers', perms: ['pos.stock.view'], to: { PUNTO_VENTA: '/pv/stock' } },
  // Configurable (migration 019): rendiciones.ver (view) / rendiciones.revisar (register reviews). Granted to every
  // administrator role, and assignable to depot roles (e.g. Encargado Depósito → /picking/control-operativo).
  { key: 'control-operativo', label: 'Control operativo', icon: 'check', perms: ['rendiciones.ver', 'rendiciones.revisar'], to: { ADMIN_COMPLEJO: '/app/control-operativo', OPERARIO: '/picking/control-operativo' } },
  // ---- depot / WMS
  { key: 'stock', label: 'Stock y lotes', icon: 'layers', perms: ['stock.ver'], to: { ADMIN_COMPLEJO: '/app/stock', OPERARIO: '/picking/stock' } },
  { key: 'recepcion', label: 'Recepción', icon: 'inbox', perms: ['inventario.gestionar'], to: { ADMIN_COMPLEJO: '/app/recepcion', OPERARIO: '/picking/recepcion' } },
  { key: 'movimientos', label: 'Movimientos', icon: 'arrow', perms: ['movements.view'], to: { ADMIN_COMPLEJO: '/app/movimientos', PUNTO_VENTA: '/pv/movimientos' } },
  { key: 'racks', label: 'Racks', icon: 'grid', perms: ['ubicaciones.ver', 'racks.gestionar'], to: { ADMIN_COMPLEJO: '/app/racks', OPERARIO: '/picking/racks' } },
  { key: 'logistica', label: 'Panel logístico', icon: 'layers', perms: ['logistica.ver'], to: { ADMIN_COMPLEJO: '/app/logistica', OPERARIO: '/picking/logistica' } },
  { key: 'reabastecimiento', label: 'Reabastecer ubicaciones', icon: 'refresh', perms: ['reabastecimiento.ejecutar'], to: { ADMIN_COMPLEJO: '/app/reabastecimiento', OPERARIO: '/picking/reabastecimiento' } },
  // ---- master data and administration
  { key: 'productos', label: 'Productos', icon: 'box', perms: ['productos.gestionar'], to: { ADMIN_COMPLEJO: '/app/productos' } },
  { key: 'importar-articulos', label: 'Importar artículos', icon: 'inbox', perms: ['productos.importar'], feature: 'importacion_articulos', to: { ADMIN_COMPLEJO: '/app/importar-articulos' } },
  { key: 'precios', label: 'Precios y canales', icon: 'tag', perms: ['precios.gestionar'], to: { ADMIN_COMPLEJO: '/app/precios' } },
  { key: 'proveedores', label: 'Proveedores', icon: 'store', perms: ['proveedores.gestionar'], to: { ADMIN_COMPLEJO: '/app/proveedores' } },
  { key: 'usuarios', label: 'Usuarios', icon: 'users', perms: ['usuarios.gestionar'], to: { ADMIN_COMPLEJO: '/app/usuarios' } },
  { key: 'roles', label: 'Roles y permisos', icon: 'users', perms: ['roles.gestionar'], to: { ADMIN_COMPLEJO: '/app/roles' } },
  { key: 'configuracion', label: 'Configuración', icon: 'refresh', perms: ['logistica.configurar'], to: { ADMIN_COMPLEJO: '/app/configuracion' } },
  { key: 'autorizaciones', label: 'Códigos de autorización', icon: 'check', perms: ['autorizacion.generar'], to: { ADMIN_COMPLEJO: '/app/autorizaciones' } },
];

/**
 * Depot staff (OPERARIO scope) reach EVERY complex module their role grants (root cause of "permission YES, menu NO":
 * Productos, Precios, Proveedores… only had an /app path, so a DEPOSITO role holding the permission got nothing).
 * The path is derived (/app/x → /picking/x) so a new module never forgets it. The home page is not derived.
 */
for (const m of MODULES) {
  const a = m.to.ADMIN_COMPLEJO;
  if (a && !m.to.OPERARIO && m.key !== 'panel' && !m.scopeOnly && a.startsWith('/app/')) m.to.OPERARIO = a.replace('/app/', '/picking/');
}

/**
 * ACTION permissions: they do not open a screen of their own, they enable buttons inside the screen of a host module
 * (one host per scope). A role holding an action must also hold the permission that opens its host screen
 * (validated when saving the role: see permissionProblems) → an action can never be granted "invisible".
 */
const T = ['transferencias', 'pv-pedidos', 'reposicion'];
export const ACTIONS = {
  'ventas.anular': ['ventas'], 'ventas.rapida': ['pos'], 'pedidos.cancelar': ['pedidos'],
  'transfers.request': T, 'transfers.approve': T, 'transfers.prepare': T, 'transfers.dispatch': T,
  'transfers.close': T, 'transfers.cancel': T, 'transfers.receive': T, 'deposito.stock.consultar': T,
  'reingresos.ver': ['transferencias', 'pv-pedidos'], 'reingresos.crear': ['transferencias', 'pv-pedidos'], 'reingresos.motivos': ['transferencias'],
  'pos.manage': ['puntos-venta'], 'pos.stock.levels': ['puntos-venta', 'pv-stock'],
  'productos.eliminar': ['productos'],
};
const STAFF_SCOPES = ['ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA'];
const byKey = new Map(MODULES.map((m) => [m.key, m]));

/** Modules a permission acts on: the ones it opens + the hosts of an action. */
function modulesOfPerm(code) {
  const own = MODULES.filter((m) => m.perms?.includes(code));
  return [...own, ...(ACTIONS[code] || []).map((k) => byKey.get(k))];
}

/** Permissions (any-of) that open the screen where an action permission works; [] for screen permissions. */
export function basePermsOf(code) {
  return ACTIONS[code] ? [...new Set(ACTIONS[code].flatMap((k) => byKey.get(k).perms || []))] : [];
}

/** User scopes in which a permission has a visible effect (a menu entry that exposes it). */
export function scopesOfPerm(code) {
  const mods = modulesOfPerm(code);
  return STAFF_SCOPES.filter((s) => mods.some((m) => m.to[s]));
}

/** Role ámbito → user scopes it can be assigned to (mirror of rbac.SCOPE_AMBITOS). */
const AMBITO_SCOPES = { DEPOSITO: ['ADMIN_COMPLEJO', 'OPERARIO'], PUNTO_VENTA: ['PUNTO_VENTA'], TODOS: STAFF_SCOPES };

/**
 * Problems of a permission set for a role of the given ámbito (empty = valid):
 *   - unknown permission (not in the module registry → it would never show anything)
 *   - permission without effect in ANY scope of the ámbito (e.g. "Gestionar productos" on a Punto de venta role)
 *   - action without the permission that opens its screen (e.g. "Anular ventas" without "Ver ventas")
 */
export function permissionProblems(ambito, codes) {
  const set = new Set(codes);
  const scopes = AMBITO_SCOPES[ambito] || [];
  const out = [];
  for (const c of set) {
    const mods = modulesOfPerm(c);
    if (!mods.length) { out.push(`"${c}" no está asociado a ningún menú`); continue; }
    if (!scopes.some((s) => mods.some((m) => m.to[s]))) { out.push(`"${c}" no tiene efecto en un rol de ámbito ${ambito}`); continue; }
    if (ACTIONS[c]) {
      const base = ACTIONS[c].flatMap((k) => byKey.get(k).perms || []);
      if (!base.some((b) => set.has(b))) out.push(`"${c}" requiere además alguno de: ${[...new Set(base)].join(', ')}`);
    }
  }
  return out;
}

const has = (perms, list) => perms === null || list.some((p) => perms.has(p));

/**
 * Modules of a user, in menu order. `perms` = Set of current permission codes (null = all, SUPER_ADMIN).
 * SUPER_ADMIN: "Complejos" + every complex module flagged `complejo: true` (shown once a complex is selected).
 */
export function modulesFor({ rol }, perms) {
  const scope = rol === 'SUPER_ADMIN' ? ['SUPER_ADMIN', 'ADMIN_COMPLEJO'] : [rol];
  const out = [];
  for (const m of MODULES) {
    const s = scope.find((x) => m.to[x]);
    if (!s) continue;
    if (rol === 'SUPER_ADMIN' && m.scopeOnly) continue; // e.g. "Mi suscripción": only for the complex's own administrator
    if (!(m.perms === null || has(perms, m.perms))) continue;
    out.push({ key: m.key, label: m.label, icon: m.icon, to: m.to[s], end: Boolean(m.end), feature: m.feature || null, complejo: rol === 'SUPER_ADMIN' && s === 'ADMIN_COMPLEJO' });
  }
  return out;
}

/**
 * Short fingerprint of the effective access of a user (scope + role + permissions). Sent on every authenticated
 * response (header X-Perm-Version) and in /auth/me: when it changes, the client refreshes /auth/me and rebuilds the
 * menu and route guards without waiting for a new login.
 */
export function permVersion({ rol, role_id: roleId }, perms) {
  const list = perms === null ? 'ALL' : [...perms].sort().join(',');
  return crypto.createHash('sha1').update(`${rol}|${roleId ?? ''}|${list}`).digest('hex').slice(0, 16);
}
