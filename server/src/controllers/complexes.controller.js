import { assertPasswordPolicy, hashPassword } from '../utils/passwords.js';
import { query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { DEFAULT_CHANNELS } from './channels.controller.js';
import { defaultRoleId, ensureComplexRoles } from '../services/rbac.js';
import { ensureCatalogSettings } from '../services/catalog.js';

export async function list(_req, res) {
  res.json(await query(
    `SELECT c.*,
            (SELECT COUNT(*) FROM users u WHERE u.complex_id = c.id AND u.rol = 'ADMIN_COMPLEJO') AS admins,
            (SELECT COUNT(*) FROM orders o WHERE o.complex_id = c.id) AS pedidos
       FROM complexes c ORDER BY c.created_at DESC`,
  ));
}

/** Crea complejo + canales por defecto + (opcional) su administrador. */
export async function create(req, res) {
  requireFields(req.body, ['nombre', 'ubicacion']);
  const { nombre, ubicacion, admin } = req.body;
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query('INSERT INTO complexes (nombre, ubicacion) VALUES (?, ?)', [nombre, ubicacion]);
    await conn.query('INSERT INTO sales_channels (complex_id, codigo, nombre) VALUES ?', [DEFAULT_CHANNELS.map(([codigo, nom]) => [r.insertId, codigo, nom])]);
    await ensureComplexRoles(conn, r.insertId);
    await ensureCatalogSettings(conn, r.insertId, nombre);
    if (admin?.email) await insertAdmin(conn, r.insertId, admin);
    return r.insertId;
  });
  res.status(201).json({ id });
}

export async function update(req, res) {
  const { nombre, ubicacion, activo, importacion_articulos: imp } = req.body;
  const flag = (v) => (v === undefined ? null : Number(Boolean(v)));
  const r = await query(
    `UPDATE complexes SET nombre = COALESCE(?, nombre), ubicacion = COALESCE(?, ubicacion), activo = COALESCE(?, activo),
            importacion_articulos = COALESCE(?, importacion_articulos) WHERE id = ?`,
    [nombre ?? null, ubicacion ?? null, flag(activo), flag(imp), req.params.id],
  );
  if (!r.affectedRows) throw new HttpError(404, 'Complejo no encontrado');
  res.json({ ok: true });
}

/** Baja lógica: preserva histórico de pedidos y stock. */
export async function deactivate(req, res) {
  const r = await query('UPDATE complexes SET activo = 0 WHERE id = ?', [req.params.id]);
  if (!r.affectedRows) throw new HttpError(404, 'Complejo no encontrado');
  res.json({ ok: true });
}

export async function listAdmins(req, res) {
  res.json(await query(
    `SELECT id, nombre, email, activo, created_at FROM users WHERE complex_id = ? AND rol = 'ADMIN_COMPLEJO' ORDER BY nombre`,
    [req.params.id],
  ));
}

export async function addAdmin(req, res) {
  const [c] = await query('SELECT id FROM complexes WHERE id = ?', [req.params.id]);
  if (!c) throw new HttpError(404, 'Complejo no encontrado');
  const id = await withTransaction((conn) => insertAdmin(conn, c.id, req.body));
  res.status(201).json({ id });
}

async function insertAdmin(conn, complexId, { nombre, email, password }) {
  requireFields({ nombre, email, password }, ['nombre', 'email', 'password']);
  assertPasswordPolicy(password, email);
  const hash = await hashPassword(password);
  await ensureComplexRoles(conn, complexId);
  const roleId = await defaultRoleId(conn, complexId, 'ADMIN_COMPLEJO');
  const [r] = await conn.query(
    `INSERT INTO users (complex_id, role_id, nombre, email, password_hash, rol) VALUES (?,?,?,?,?, 'ADMIN_COMPLEJO')`,
    [complexId, roleId, nombre, String(email).trim().toLowerCase(), hash],
  );
  return r.insertId;
}
