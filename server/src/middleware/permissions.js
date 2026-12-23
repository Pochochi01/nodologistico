import { pool, query } from '../config/db.js';
import { BLOCK_MESSAGES, blockOf } from '../services/subscriptions.js';
import { HttpError } from '../utils/http.js';
import { permissionsOf } from '../services/rbac.js';
import { permVersion } from '../services/modules.js';

/**
 * Permisos configurables (tablas roles / role_permissions). Ver services/rbac.js.
 * `attachPermissions` corre tras `authenticate` y deja en req.user:
 *   - permisos: Set de códigos (null = todos, SUPER_ADMIN)
 *   - role_id vigente (leído de BD en cada request: cambios de rol y bajas aplican al instante)
 */
export async function attachPermissions(req, res, next) {
  try {
    const [u] = await query('SELECT activo, role_id, rol, complex_id, point_of_sale_id, nombre, sesion_version FROM users WHERE id = ?', [req.user.id]);
    if (!u || !u.activo) throw new HttpError(401, 'Usuario deshabilitado o inexistente');
    // Password / scope / POS changed or user deactivated since the token was issued → the session is revoked
    if (Number(req.user.sv) !== Number(u.sesion_version)) throw new HttpError(401, 'La sesión expiró: sus datos de acceso cambiaron. Ingrese nuevamente');
    // Scope, tenant and POS ALWAYS from the database (the JWT only identifies the user): an edited user never keeps
    // the access of its old scope until the token expires
    Object.assign(req.user, { role_id: u.role_id, rol: u.rol, complex_id: u.complex_id, point_of_sale_id: u.point_of_sale_id, nombre: u.nombre });
    // A session opened before the complex was blocked (debt, suspension, deactivation) stops working at once:
    // checked on EVERY request from the database, not from the token.
    if (u.complex_id) {
      const motivo = await blockOf(pool, u.complex_id);
      if (motivo) throw new HttpError(403, BLOCK_MESSAGES[motivo], { code: 'COMPLEX_BLOCKED', motivo });
    }
    req.user.permisos = await permissionsOf(req.user);
    // Fingerprint of the CURRENT access: the client compares it with the one of its /auth/me and refreshes on change
    // (role edited, permission revoked/granted, role reassigned) without waiting for a new login.
    res.set('X-Perm-Version', permVersion(req.user, req.user.permisos));
    next();
  } catch (e) { next(e); }
}

export const can = (user, perm) => user?.rol === 'SUPER_ADMIN' || Boolean(user?.permisos?.has(perm));

/** Lista de permisos para el frontend (/auth/me). */
export async function permissionsFor(user) {
  if (user.rol === 'SUPER_ADMIN') return (await query('SELECT codigo FROM permissions ORDER BY codigo')).map((p) => p.codigo);
  return [...(user.permisos || await permissionsOf(user))].sort();
}

/**
 * Like requirePerm but only for staff/PV scopes: CLIENTE users (B2B customers) are authorized by their scope
 * (they only see their own data, filtered in the controller).
 */
export const requirePermStaff = (...perms) => (req, res, next) => (req.user?.rol === 'CLIENTE' ? next() : requirePerm(...perms)(req, res, next));

/** Middleware: exige al menos uno de los permisos indicados. */
export const requirePerm = (...perms) => (req, _res, next) => {
  if (perms.some((p) => can(req.user, p))) return next();
  logDenied(req, perms);
  next(new HttpError(403, 'No tiene permisos para esta acción'));
};

/**
 * Denied access attempt → audit_log (ACCESO_DENEGADO): user, scope, role, IP, method, path and the permissions that
 * were missing. Fire-and-forget: logging never changes the response. Throttled per user+route (1/min) so a page
 * that polls cannot flood the table.
 */
const deniedSeen = new Map();
export function logDenied(req, perms = []) {
  const key = `${req.user?.id}|${req.method}|${req.baseUrl}${req.route?.path || req.path}`;
  const now = Date.now();
  if (now - (deniedSeen.get(key) || 0) < 60_000) return;
  deniedSeen.set(key, now);
  if (deniedSeen.size > 5000) deniedSeen.clear();
  query(
    `INSERT INTO audit_log (complex_id, user_id, entidad, entidad_id, accion, ip, detalle) VALUES (?,?,?,?,?,?,?)`,
    [req.complexId ?? req.user?.complex_id ?? null, req.user?.id ?? null, 'acceso', 0, 'ACCESO_DENEGADO', req.ip || null,
      JSON.stringify({ metodo: req.method, ruta: req.originalUrl.split('?')[0], rol: req.user?.rol, role_id: req.user?.role_id ?? null, permisos_requeridos: perms })],
  ).catch(() => {});
}
