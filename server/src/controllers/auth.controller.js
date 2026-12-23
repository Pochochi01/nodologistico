import { query, withTransaction } from '../config/db.js';
import { signToken } from '../middleware/auth.js';
import { permissionsFor } from '../middleware/permissions.js';
import { modulesFor, permVersion } from '../services/modules.js';
import { HttpError, requireFields } from '../utils/http.js';
import { assertPasswordPolicy, hashPassword, verifyPassword } from '../utils/passwords.js';
import { audit } from '../services/audit.js';
import { pool } from '../config/db.js';
import { logEvent } from '../utils/logger.js';
import { BLOCK_MESSAGES, blockOf, evaluateComplex, platformContact } from '../services/subscriptions.js';
import { signPayToken } from './subscriptions.controller.js';

export async function login(req, res) {
  requireFields(req.body, ['email', 'password']);
  const [user] = await query(
    `SELECT u.id, u.nombre, u.email, u.password_hash, u.rol, u.complex_id, u.point_of_sale_id, u.activo, u.sesion_version,
            c.nombre AS complex_nombre, c.activo AS complex_activo, pos.activo AS pos_activo
       FROM users u LEFT JOIN complexes c ON c.id = u.complex_id
       LEFT JOIN points_of_sale pos ON pos.id = u.point_of_sale_id
      WHERE u.email = ?`,
    [String(req.body.email).trim().toLowerCase()],
  );
  const ok = user && (await verifyPassword(req.body.password, user.password_hash));
  if (!ok) throw new HttpError(401, 'Credenciales inválidas');
  if (!user.activo) throw new HttpError(403, 'Usuario deshabilitado');
  // Credentials are checked FIRST: nothing about the complex or its debt is revealed to a wrong password.
  // Then the subscription is brought up to date (the hourly job may not have run yet) and the access decided.
  if (user.complex_id) {
    try { await evaluateComplex(user.complex_id); } catch (e) { logEvent('warn', 'Suscripción: no se pudo evaluar al iniciar sesión', { complex_id: user.complex_id, error: e.message }); }
    const motivo = await blockOf(pool, user.complex_id);
    if (motivo) {
      const [[acc]] = await pool.query("SELECT estado FROM mp_accounts WHERE id = 1").catch(() => [[null]]);
      const canPay = motivo === 'DEUDA' && user.rol === 'ADMIN_COMPLEJO' && acc?.estado === 'CONECTADA';
      throw new HttpError(403, BLOCK_MESSAGES[motivo], {
        code: 'COMPLEX_BLOCKED', motivo, complejo: user.complex_nombre, contacto: await platformContact(),
        ...(canPay ? { pago_token: signPayToken(user) } : {}),
      });
    }
  }
  if (user.point_of_sale_id && !user.pos_activo) throw new HttpError(403, 'El punto de venta está dado de baja');
  const { password_hash, activo, complex_activo, pos_activo, sesion_version, ...safe } = user;
  res.json({ token: signToken(user), user: safe });
}

export async function me(req, res) {
  const [user] = await query(
    `SELECT u.id, u.nombre, u.email, u.rol, u.complex_id, c.nombre AS complex_nombre, c.importacion_articulos,
            u.point_of_sale_id, pos.nombre AS pos_nombre, pos.codigo AS pos_codigo, u.role_id, ro.nombre AS role_nombre,
            ca.sales_channel_id, sc.nombre AS canal_nombre, ca.razon_social
       FROM users u
       LEFT JOIN complexes c ON c.id = u.complex_id
       LEFT JOIN points_of_sale pos ON pos.id = u.point_of_sale_id
       LEFT JOIN roles ro ON ro.id = u.role_id
       LEFT JOIN client_accounts ca ON ca.user_id = u.id
       LEFT JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      WHERE u.id = ?`,
    [req.user.id],
  );
  if (!user) throw new HttpError(404, 'Usuario no encontrado');
  // Always computed from the database at request time: role, permissions and menu modules are never cached on the client
  // beyond this response (Cache-Control: no-store), nor stored in the JWT.
  const perms = req.user.permisos; // Set of the current permissions (null = all, SUPER_ADMIN) — attachPermissions
  res.set('Cache-Control', 'no-store');
  res.json({
    ...user, role_nombre: user.role_nombre, permisos: await permissionsFor(req.user),
    modulos: modulesFor(req.user, perms), permisos_version: permVersion(req.user, perms),
  });
}

/** Cambio de la propia contraseña: exige la actual. */
export async function changePassword(req, res) {
  const { actual, nueva } = req.body || {};
  const [u] = await query('SELECT id, email, password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!u || !(await verifyPassword(actual, u.password_hash))) throw new HttpError(403, 'La contraseña actual no es correcta');
  assertPasswordPolicy(nueva, u.email);
  if (await verifyPassword(nueva, u.password_hash)) throw new HttpError(400, 'La nueva contraseña debe ser distinta de la actual');
  await withTransaction(async (conn) => {
    // New session version: every OTHER open session of this user is closed; this one receives a fresh token
    await conn.query('UPDATE users SET password_hash = ?, sesion_version = sesion_version + 1 WHERE id = ?', [await hashPassword(nueva), u.id]);
    await audit(conn, req, { entidad: 'user', entidadId: u.id, accion: 'CAMBIO_CONTRASENA' }); // nunca se audita el valor
  });
  const [fresh] = await query('SELECT id, nombre, rol, complex_id, point_of_sale_id, sesion_version FROM users WHERE id = ?', [u.id]);
  res.json({ ok: true, token: signToken(fresh) });
}
