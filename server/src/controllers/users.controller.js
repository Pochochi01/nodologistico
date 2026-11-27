import { assertPasswordPolicy, hashPassword } from '../utils/passwords.js';
import { query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { assertOwned } from '../utils/tenant.js';
import { audit } from '../services/audit.js';
import { SCOPE_AMBITOS, defaultRoleId } from '../services/rbac.js';

export async function list(req, res) {
  res.json(await query(
    `SELECT u.id, u.nombre, u.email, u.rol, u.activo, u.created_at,
            ca.razon_social, ca.cuit, ca.sales_channel_id, sc.nombre AS canal_nombre,
            u.point_of_sale_id, pos.nombre AS pos_nombre, u.role_id, ro.nombre AS role_nombre
       FROM users u
       LEFT JOIN roles ro ON ro.id = u.role_id
       LEFT JOIN points_of_sale pos ON pos.id = u.point_of_sale_id
       LEFT JOIN client_accounts ca ON ca.user_id = u.id
       LEFT JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      WHERE u.complex_id = ? ${req.query.rol ? 'AND u.rol = ?' : ''}
      ORDER BY u.rol, u.nombre`,
    req.query.rol ? [req.complexId, req.query.rol] : [req.complexId],
  ));
}

/** Alta de OPERARIO / CLIENTE / PUNTO_VENTA / ADMIN_COMPLEJO dentro del complejo activo. */
export async function create(req, res) {
  requireFields(req.body, ['nombre', 'email', 'password', 'rol']);
  const { nombre, email, password, rol } = req.body;
  if (!['OPERARIO', 'CLIENTE', 'ADMIN_COMPLEJO', 'PUNTO_VENTA'].includes(rol)) throw new HttpError(400, 'Rol inválido');
  assertPasswordPolicy(password, email);
  if (rol === 'CLIENTE') requireFields(req.body, ['sales_channel_id', 'razon_social', 'cuit']);
  if (rol === 'PUNTO_VENTA') requireFields(req.body, ['point_of_sale_id']);

  const id = await withTransaction(async (conn) => {
    let posId = null;
    if (rol === 'PUNTO_VENTA') {
      await assertOwned(conn, 'points_of_sale', req.body.point_of_sale_id, req.complexId, 'Punto de venta');
      posId = Number(req.body.point_of_sale_id);
    }
    const roleId = req.body.role_id
      ? await assertRoleFor(conn, req.complexId, rol, Number(req.body.role_id))
      : await defaultRoleId(conn, req.complexId, rol);
    const hash = await hashPassword(password);
    const [r] = await conn.query(
      'INSERT INTO users (complex_id, point_of_sale_id, role_id, nombre, email, password_hash, rol) VALUES (?,?,?,?,?,?,?)',
      [req.complexId, posId, roleId, nombre, String(email).trim().toLowerCase(), hash, rol],
    );
    if (rol === 'CLIENTE') {
      const [ch] = await conn.query('SELECT id FROM sales_channels WHERE id = ? AND complex_id = ?', [req.body.sales_channel_id, req.complexId]);
      if (!ch.length) throw new HttpError(400, 'Canal inválido');
      await conn.query(
        'INSERT INTO client_accounts (user_id, sales_channel_id, razon_social, cuit, direccion_entrega) VALUES (?,?,?,?,?)',
        [r.insertId, req.body.sales_channel_id, req.body.razon_social, req.body.cuit, req.body.direccion_entrega || null],
      );
    }
    await audit(conn, req, { entidad: 'user', entidadId: r.insertId, accion: 'CREACION', valorNuevo: { nombre, email, rol, role_id: roleId, point_of_sale_id: posId } });
    return r.insertId;
  });
  res.status(201).json({ id });
}

/** El rol configurable debe pertenecer al complejo, estar activo y ser compatible con el ámbito del usuario. */
async function assertRoleFor(conn, complexId, scope, roleId) {
  const [[role]] = await conn.query('SELECT id, ambito, activo FROM roles WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [roleId, complexId]);
  if (!role || !role.activo) throw new HttpError(404, 'Rol no encontrado o inactivo');
  if (!SCOPE_AMBITOS[scope]?.includes(role.ambito)) throw new HttpError(422, `El rol de ámbito ${role.ambito} no se puede asignar a un usuario ${scope}`);
  return role.id;
}

export async function setRole(req, res) {
  await withTransaction(async (conn) => {
    const [[user]] = await conn.query('SELECT id, rol, role_id FROM users WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!user) throw new HttpError(404, 'Usuario no encontrado');
    if (user.id === req.user.id) throw new HttpError(400, 'No puede cambiar su propio rol');
    const roleId = await assertRoleFor(conn, req.complexId, user.rol, Number(req.body.role_id));
    await conn.query('UPDATE users SET role_id = ? WHERE id = ?', [roleId, user.id]);
    await audit(conn, req, { entidad: 'user', entidadId: user.id, accion: 'CAMBIO_ROL', valorAnterior: { role_id: user.role_id }, valorNuevo: { role_id: roleId } });
  });
  res.json({ ok: true });
}

export async function setActive(req, res) {
  if (Number(req.params.id) === req.user.id) throw new HttpError(400, 'No puede desactivarse a sí mismo');
  const activo = Number(Boolean(req.body.activo));
  await withTransaction(async (conn) => {
    const [r] = await conn.query('UPDATE users SET activo = ? WHERE id = ? AND complex_id = ?', [activo, req.params.id, req.complexId]);
    if (!r.affectedRows) throw new HttpError(404, 'Usuario no encontrado');
    await audit(conn, req, { entidad: 'user', entidadId: Number(req.params.id), accion: activo ? 'ACTIVACION' : 'DESACTIVACION', valorNuevo: { activo } });
  });
  res.json({ ok: true });
}

/** Blanqueo de contraseña por un administrador del complejo (no aplica a sí mismo: usar cambio propio). */
export async function resetPassword(req, res) {
  if (Number(req.params.id) === req.user.id) throw new HttpError(400, 'Use "Cambiar mi contraseña"');
  await withTransaction(async (conn) => {
    const [[u]] = await conn.query('SELECT id, email FROM users WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!u) throw new HttpError(404, 'Usuario no encontrado');
    assertPasswordPolicy(req.body?.password, u.email);
    await conn.query('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(req.body.password), u.id]);
    await audit(conn, req, { entidad: 'user', entidadId: u.id, accion: 'BLANQUEO_CONTRASENA' });
  });
  res.json({ ok: true });
}
