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
