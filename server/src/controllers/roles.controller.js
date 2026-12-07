import { query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { audit, auditChange } from '../services/audit.js';
import { invalidateRole } from '../services/rbac.js';
import { basePermsOf, permissionProblems, scopesOfPerm } from '../services/modules.js';
import { can } from '../middleware/permissions.js';

const AMBITOS = ['DEPOSITO', 'PUNTO_VENTA', 'TODOS'];

/** Catálogo global de permisos, agrupado por módulo en el frontend. */
export async function listPermissions(_req, res) {
  const rows = await query('SELECT codigo, modulo, descripcion FROM permissions ORDER BY modulo, codigo');
  // ambitos: user scopes where it has an effect · requiere: any-of permissions that open the screen of an action
  res.json(rows.map((p) => ({ ...p, ambitos: scopesOfPerm(p.codigo), requiere: basePermsOf(p.codigo) })));
}

/** Roles del complejo con sus permisos y cantidad de usuarios (2 consultas, sin N+1). */
export async function list(req, res) {
  const roles = await query(
    `SELECT r.id, r.nombre, r.descripcion, r.ambito, r.es_sistema, r.activo, COUNT(u.id) AS usuarios
       FROM roles r LEFT JOIN users u ON u.role_id = r.id
      WHERE r.complex_id = ? AND r.deleted_at IS NULL GROUP BY r.id ORDER BY r.es_sistema DESC, r.nombre`, [req.complexId]);
  const perms = await query(
    `SELECT rp.role_id, rp.permission_code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
      WHERE r.complex_id = ? AND r.deleted_at IS NULL`, [req.complexId]);
  const byRole = {};
  for (const p of perms) (byRole[p.role_id] ||= []).push(p.permission_code);
  // problemas: inconsistencies of roles saved before this validation existed (shown as a warning in the editor)
  res.json(roles.map((r) => ({ ...r, permisos: (byRole[r.id] || []).sort(), problemas: permissionProblems(r.ambito, byRole[r.id] || []) })));
}

/**
 * Permissions of a role: they must exist, have an effect for the ámbito (menu + screen), carry the base permission of
 * every action, and (anti privilege escalation) be held by the editor: nobody grants what they do not have.
 * `before` = permissions the role already had (kept ones are not re-checked against the editor).
 */
async function validPermissions(conn, req, codes, ambito, before = []) {
  if (!Array.isArray(codes)) throw new HttpError(400, 'permisos debe ser una lista');
  const uniq = [...new Set(codes)];
  if (uniq.length) {
    const [rows] = await conn.query('SELECT codigo FROM permissions WHERE codigo IN (?)', [uniq]);
    if (rows.length !== uniq.length) throw new HttpError(400, 'Hay permisos inexistentes');
  }
  const problems = permissionProblems(ambito, uniq);
  if (problems.length) throw new HttpError(400, `Permisos inconsistentes: ${problems.join('; ')}`, problems);
  const prev = new Set(before);
  const foreign = uniq.filter((c) => !prev.has(c) && !can(req.user, c));
  if (foreign.length) throw new HttpError(403, `No puede otorgar permisos que usted no tiene: ${foreign.join(', ')}`);
  return uniq;
}

export async function create(req, res) {
  requireFields(req.body, ['nombre', 'ambito']);
  const { nombre, descripcion, ambito, permisos = [] } = req.body;
  if (!AMBITOS.includes(ambito)) throw new HttpError(400, 'Ámbito inválido');
  const id = await withTransaction(async (conn) => {
    const codes = await validPermissions(conn, req, permisos, ambito);
    const [r] = await conn.query('INSERT INTO roles (complex_id, nombre, descripcion, ambito) VALUES (?,?,?,?)',
      [req.complexId, String(nombre).trim(), descripcion || null, ambito]);
    if (codes.length) await conn.query('INSERT INTO role_permissions (role_id, permission_code) VALUES ?', [codes.map((c) => [r.insertId, c])]);
    await audit(conn, req, { entidad: 'role', entidadId: r.insertId, accion: 'CREACION', valorNuevo: { nombre, ambito, permisos: codes } });
    return r.insertId;
  });
  res.status(201).json({ id });
}

/** Edición de nombre/descripción/ámbito/permisos/activo. Los roles de sistema (Administrador General) son inmutables. */
export async function update(req, res) {
  const b = req.body;
  await withTransaction(async (conn) => {
    const [[role]] = await conn.query('SELECT * FROM roles WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!role) throw new HttpError(404, 'Rol no encontrado');
    if (role.es_sistema) throw new HttpError(409, `"${role.nombre}" es un rol de sistema y no puede modificarse`);
    if (b.ambito !== undefined && !AMBITOS.includes(b.ambito)) throw new HttpError(400, 'Ámbito inválido');
    const after = {
      nombre: b.nombre !== undefined ? String(b.nombre).trim() : role.nombre,
      descripcion: b.descripcion !== undefined ? b.descripcion || null : role.descripcion,
      ambito: b.ambito ?? role.ambito,
      activo: b.activo !== undefined ? Number(Boolean(b.activo)) : role.activo,
    };
    if (after.ambito !== role.ambito) {
      const [[bad]] = await conn.query(
        `SELECT COUNT(*) AS n FROM users WHERE role_id = ? AND (
           (? = 'DEPOSITO' AND rol = 'PUNTO_VENTA') OR (? = 'PUNTO_VENTA' AND rol IN ('ADMIN_COMPLEJO','OPERARIO')))`, [role.id, after.ambito, after.ambito]);
      if (bad.n) throw new HttpError(409, `Hay ${bad.n} usuario(s) incompatibles con el ámbito ${after.ambito}`);
    }
    await conn.query('UPDATE roles SET nombre = ?, descripcion = ?, ambito = ?, activo = ? WHERE id = ?',
      [after.nombre, after.descripcion, after.ambito, after.activo, role.id]);
    const before = { ...role };
    const [prev] = await conn.query('SELECT permission_code FROM role_permissions WHERE role_id = ?', [role.id]);
    // Anti escalation: a role with permissions the editor lacks is managed only by someone who holds them all
    if (prev.some((p) => !can(req.user, p.permission_code))) throw new HttpError(403, 'El rol tiene permisos que usted no posee: no puede modificarlo');
    // Changing only the ámbito also re-validates the current permissions against it
    if (Array.isArray(b.permisos) || after.ambito !== role.ambito) {
      const codes = await validPermissions(conn, req, Array.isArray(b.permisos) ? b.permisos : prev.map((p) => p.permission_code), after.ambito, prev.map((p) => p.permission_code));
      before.permisos = prev.map((p) => p.permission_code).sort().join(',');
      after.permisos = [...codes].sort().join(',');
      await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [role.id]);
      if (codes.length) await conn.query('INSERT INTO role_permissions (role_id, permission_code) VALUES ?', [codes.map((c) => [role.id, c])]);
    }
    await auditChange(conn, req, { entidad: 'role', entidadId: role.id, before, after });
  });
  invalidateRole(req.params.id);
  res.json({ ok: true });
}

/** Baja lógica. Requiere que no tenga usuarios asignados. */
export async function remove(req, res) {
  await withTransaction(async (conn) => {
    const [[role]] = await conn.query('SELECT id, nombre, es_sistema FROM roles WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!role) throw new HttpError(404, 'Rol no encontrado');
    if (role.es_sistema) throw new HttpError(409, 'Los roles de sistema no pueden eliminarse');
    const [[u]] = await conn.query('SELECT COUNT(*) AS n FROM users WHERE role_id = ?', [role.id]);
    if (u.n) throw new HttpError(409, `El rol tiene ${u.n} usuario(s) asignados`);
    // Libera el nombre para poder reutilizarlo (UNIQUE complex_id+nombre)
    await conn.query('UPDATE roles SET deleted_at = NOW(), activo = 0, nombre = CONCAT(nombre, " (baja ", id, ")") WHERE id = ?', [role.id]);
    await audit(conn, req, { entidad: 'role', entidadId: role.id, accion: 'BAJA', valorAnterior: { nombre: role.nombre } });
  });
  invalidateRole(req.params.id);
  res.json({ ok: true });
}
