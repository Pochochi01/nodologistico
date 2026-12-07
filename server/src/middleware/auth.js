import jwt from 'jsonwebtoken';
import { HttpError } from '../utils/http.js';

export const ROLES = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN_COMPLEJO: 'ADMIN_COMPLEJO',
  OPERARIO: 'OPERARIO',
  CLIENTE: 'CLIENTE',
  PUNTO_VENTA: 'PUNTO_VENTA',
});

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, rol: user.rol, complex_id: user.complex_id, point_of_sale_id: user.point_of_sale_id ?? null, nombre: user.nombre, sv: user.sesion_version ?? 0 },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
  );
}

/** Verifica el JWT (header Authorization o ?token= para SSE). */
export function authenticate(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  if (!token) return next(new HttpError(401, 'Token requerido'));
  try {
    const p = jwt.verify(token, process.env.JWT_SECRET);
    req.user = { id: p.sub, rol: p.rol, complex_id: p.complex_id, point_of_sale_id: p.point_of_sale_id ?? null, nombre: p.nombre, sv: p.sv ?? 0 };
    next();
  } catch {
    next(new HttpError(401, 'Token inválido o expirado'));
  }
}

/** RBAC: permite solo los roles indicados. */
export const authorize = (...roles) => (req, _res, next) => {
  if (roles.includes(req.user?.rol)) return next();
  import('./permissions.js').then((m) => m.logDenied(req, [`ámbito: ${roles.join('|')}`])).catch(() => {});
  next(new HttpError(403, 'No tiene permisos para esta acción'));
};

/**
 * Resuelve el tenant activo en req.complexId.
 * - Usuarios de complejo: siempre su propio complex_id (no puede sobreescribirse).
 * - SUPER_ADMIN: debe indicar el complejo vía header X-Complex-Id.
 */
export function resolveTenant(req, _res, next) {
  if (req.user.rol === ROLES.SUPER_ADMIN) {
    // ?complex_id= solo para EventSource (SSE), que no permite headers personalizados
    const id = Number(req.headers['x-complex-id'] || req.query.complex_id);
    if (!id) return next(new HttpError(400, 'Seleccione un complejo (header X-Complex-Id)'));
    req.complexId = id;
  } else {
    req.complexId = req.user.complex_id;
  }
  next();
}
