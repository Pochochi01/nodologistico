import { query } from '../config/db.js';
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
    const [u] = await query('SELECT activo, role_id FROM users WHERE id = ?', [req.user.id]);
    if (!u || !u.activo) throw new HttpError(401, 'Usuario deshabilitado o inexistente');
    req.user.role_id = u.role_id;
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
export const requirePerm = (...perms) => (req, _res, next) =>
  perms.some((p) => can(req.user, p)) ? next() : next(new HttpError(403, 'No tiene permisos para esta acción'));
