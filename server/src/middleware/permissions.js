import { query } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { permissionsOf } from '../services/rbac.js';

/**
 * Permisos configurables (tablas roles / role_permissions). Ver services/rbac.js.
 * `attachPermissions` corre tras `authenticate` y deja en req.user:
 *   - permisos: Set de códigos (null = todos, SUPER_ADMIN)
 *   - role_id vigente (leído de BD en cada request: cambios de rol y bajas aplican al instante)
 */
export async function attachPermissions(req, _res, next) {
  try {
    const [u] = await query('SELECT activo, role_id FROM users WHERE id = ?', [req.user.id]);
    if (!u || !u.activo) throw new HttpError(401, 'Usuario deshabilitado o inexistente');
    req.user.role_id = u.role_id;
    req.user.permisos = await permissionsOf(req.user);
    next();
  } catch (e) { next(e); }
}

export const can = (user, perm) => user?.rol === 'SUPER_ADMIN' || Boolean(user?.permisos?.has(perm));

/** Lista de permisos para el frontend (/auth/me). */
export async function permissionsFor(user) {
  if (user.rol === 'SUPER_ADMIN') return (await query('SELECT codigo FROM permissions ORDER BY codigo')).map((p) => p.codigo);
  return [...(user.permisos || await permissionsOf(user))].sort();
}

/** Middleware: exige al menos uno de los permisos indicados. */
export const requirePerm = (...perms) => (req, _res, next) =>
  perms.some((p) => can(req.user, p)) ? next() : next(new HttpError(403, 'No tiene permisos para esta acción'));
