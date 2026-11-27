import { pool } from '../config/db.js';

/**
 * RBAC configurable (decisión D1):
 *  - users.rol      = ÁMBITO (qué datos ve: SUPER_ADMIN, personal de complejo, CLIENTE, PUNTO_VENTA).
 *  - users.role_id  = ROL configurable (qué puede hacer) → role_permissions.
 * Los permisos por rol se cachean en memoria y se invalidan al editar roles.
 * En despliegues con varias instancias, reducir TTL o invalidar vía pub/sub.
 */
const TTL_MS = 60_000;
const cache = new Map(); // role_id -> { perms:Set, activo, at }

export function invalidateRole(roleId) {
  if (roleId === undefined) cache.clear(); else cache.delete(Number(roleId));
}

async function rolePerms(roleId) {
  const hit = cache.get(roleId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  const [rows] = await pool.query(
    `SELECT r.activo, r.deleted_at, rp.permission_code FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_id = r.id WHERE r.id = ?`, [roleId]);
  const entry = {
    activo: Boolean(rows[0]?.activo) && !rows[0]?.deleted_at,
    perms: new Set(rows.map((r) => r.permission_code).filter(Boolean)),
    at: Date.now(),
  };
  cache.set(roleId, entry);
  return entry;
}

/** Permisos efectivos de un usuario (role inactivo → sin permisos). */
export async function permissionsOf({ rol, role_id: roleId }) {
  if (rol === 'SUPER_ADMIN') return null; // null = todos
  if (!roleId) return new Set();
  const r = await rolePerms(roleId);
  return r.activo ? r.perms : new Set();
}

/** Copia las plantillas del sistema (roles con complex_id NULL) a un complejo nuevo. Idempotente. */
export async function ensureComplexRoles(conn, complexId) {
  await conn.query(
    `INSERT IGNORE INTO roles (complex_id, nombre, descripcion, ambito, es_sistema)
     SELECT ?, nombre, descripcion, ambito, es_sistema FROM roles WHERE complex_id IS NULL`, [complexId]);
  await conn.query(
    `INSERT IGNORE INTO role_permissions (role_id, permission_code)
     SELECT r.id, tp.permission_code FROM roles r
       JOIN roles t ON t.complex_id IS NULL AND t.nombre = r.nombre
       JOIN role_permissions tp ON tp.role_id = t.id
      WHERE r.complex_id = ?`, [complexId]);
}

/** Rol por defecto según ámbito (compatibilidad con los permisos históricos de cada rol fijo). */
export const DEFAULT_ROLE_BY_SCOPE = {
  ADMIN_COMPLEJO: 'Administrador General',
  OPERARIO: 'Encargado Depósito',
  PUNTO_VENTA: 'Encargado Punto de Venta',
};

/** Ámbitos de rol compatibles con cada tipo de usuario. */
export const SCOPE_AMBITOS = {
  ADMIN_COMPLEJO: ['TODOS', 'DEPOSITO'],
  OPERARIO: ['TODOS', 'DEPOSITO'],
  PUNTO_VENTA: ['TODOS', 'PUNTO_VENTA'],
  CLIENTE: [],
};

export async function defaultRoleId(conn, complexId, scope) {
  const nombre = DEFAULT_ROLE_BY_SCOPE[scope];
  if (!nombre) return null;
  const [[r]] = await conn.query('SELECT id FROM roles WHERE complex_id = ? AND nombre = ? AND deleted_at IS NULL', [complexId, nombre]);
  return r?.id ?? null;
}
