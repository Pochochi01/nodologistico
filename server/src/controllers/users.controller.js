import { assertPasswordPolicy, hashPassword } from '../utils/passwords.js';
import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { assertOwned } from '../utils/tenant.js';
import { audit, auditChange } from '../services/audit.js';
import { SCOPE_AMBITOS, defaultRoleId } from '../services/rbac.js';
import { applySearch } from '../utils/search.js';

/**
 * Users of the active complex.
 *
 * users.rol (scope: ADMIN_COMPLEJO / OPERARIO / PUNTO_VENTA / CLIENTE) decides WHAT DATA a user sees;
 * users.role_id (configurable role → role_permissions) decides WHAT IT CAN DO. Both are re-read from the database on
 * every request (middleware/permissions.js), so every change here applies immediately, without a new login.
 *
 * Anti privilege escalation (applies to create / edit / role / password / activation / delete):
 *   - only administrators (scope ADMIN_COMPLEJO or SUPER_ADMIN) manage administrator users;
 *   - an actor only manages users whose permissions are a subset of its own (a Supervisor with usuarios.gestionar
 *     cannot reset the Administrador General's password nor deactivate it);
 *   - an actor only assigns roles whose permissions it holds itself.
 * The last active "Administrador General" of a complex can never be deactivated, demoted or deleted.
 */
const STAFF_SCOPES = ['ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA'];
const SCOPES = [...STAFF_SCOPES, 'CLIENTE'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isSuper = (req) => req.user.rol === 'SUPER_ADMIN';

/** Permission codes of a set of roles → Map(role_id → Set). */
async function rolePermMap(db, roleIds) {
  const ids = [...new Set(roleIds.filter(Boolean))];
  const map = new Map(ids.map((id) => [id, new Set()]));
  if (!ids.length) return map;
  const [rows] = await db.query(
    `SELECT rp.role_id, rp.permission_code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
      WHERE rp.role_id IN (?) AND r.activo = 1 AND r.deleted_at IS NULL`, [ids]);
  for (const r of rows) map.get(r.role_id).add(r.permission_code);
  return map;
}

/** Can the current user manage a user with this scope and permissions? Returns the reason when it cannot. */
function manageBlock(req, scope, perms) {
  if (isSuper(req)) return null;
  if (scope === 'ADMIN_COMPLEJO' && req.user.rol !== 'ADMIN_COMPLEJO') return 'Solo un administrador puede gestionar usuarios administradores';
  const mine = req.user.permisos || new Set();
  const extra = [...(perms || [])].filter((p) => !mine.has(p));
  return extra.length ? `El usuario tiene permisos que usted no posee (${extra.slice(0, 4).join(', ')}${extra.length > 4 ? '…' : ''})` : null;
}

/** System role "Administrador General" of the complex (es_sistema). */
async function adminGeneralRoleId(db, complexId) {
  const [[r]] = await db.query("SELECT id FROM roles WHERE complex_id = ? AND es_sistema = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1", [complexId]);
  return r?.id ?? null;
}

/** 409 when `user` is the last ACTIVE Administrador General of the complex and the change would remove that condition. */
async function assertNotLastAdmin(conn, complexId, user, what) {
  const agId = await adminGeneralRoleId(conn, complexId);
  if (!agId || user.role_id !== agId || user.rol !== 'ADMIN_COMPLEJO' || !user.activo) return;
  const [[o]] = await conn.query(
    "SELECT COUNT(*) AS n FROM users WHERE complex_id = ? AND role_id = ? AND rol = 'ADMIN_COMPLEJO' AND activo = 1 AND id <> ?",
    [complexId, agId, user.id]);
  if (!o.n) throw new HttpError(409, `No se puede ${what}: es el último Administrador General activo del complejo`);
}

/** The configurable role must belong to the complex, be active and match the user scope. */
async function assertRoleFor(conn, complexId, scope, roleId) {
  const [[role]] = await conn.query('SELECT id, ambito, activo FROM roles WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [roleId, complexId]);
  if (!role || !role.activo) throw new HttpError(404, 'Rol no encontrado o inactivo');
  if (!SCOPE_AMBITOS[scope]?.includes(role.ambito)) throw new HttpError(422, `El rol de ámbito ${role.ambito} no se puede asignar a un usuario ${scope}`);
  return role.id;
}

/** Scope + role the actor is allowed to grant (anti escalation). */
async function assertGrantable(conn, req, scope, roleId) {
  const perms = roleId ? (await rolePermMap(conn, [roleId])).get(roleId) : new Set();
  const why = manageBlock(req, scope, perms);
  if (why) throw new HttpError(403, `No puede asignar ese acceso: ${why.charAt(0).toLowerCase()}${why.slice(1)}`);
}

async function assertUniqueEmail(conn, email, exceptId = 0) {
  const [[d]] = await conn.query('SELECT id FROM users WHERE email = ? AND id <> ?', [email, exceptId]);
  if (d) throw new HttpError(409, 'El correo ya está registrado para otro usuario');
}

const cleanEmail = (v) => {
  const e = String(v ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(e) || e.length > 160) throw new HttpError(400, 'Correo inválido');
  return e;
};
const optText = (v, max) => {
  const t = String(v ?? '').trim();
  if (t.length > max) throw new HttpError(400, `Texto demasiado largo (máx. ${max})`);
  return t || null;
};
const reqText = (v, label, max) => {
  const t = optText(v, max);
  if (!t) throw new HttpError(400, `${label} es obligatorio`);
  return t;
};

export async function list(req, res) {
  const rows = await query(
    `SELECT u.id, u.nombre, u.apellido, u.email, u.telefono, u.rol, u.activo, u.created_at,
            ca.razon_social, ca.cuit, ca.sales_channel_id, ca.direccion_entrega, sc.nombre AS canal_nombre,
            u.point_of_sale_id, pos.nombre AS pos_nombre, u.role_id, ro.nombre AS role_nombre, ro.es_sistema AS role_sistema
       FROM users u
       LEFT JOIN roles ro ON ro.id = u.role_id
       LEFT JOIN points_of_sale pos ON pos.id = u.point_of_sale_id
       LEFT JOIN client_accounts ca ON ca.user_id = u.id
       LEFT JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      WHERE u.complex_id = ? ${req.query.rol ? 'AND u.rol = ?' : ''}
      ORDER BY u.rol, u.nombre`,
    req.query.rol ? [req.complexId, req.query.rol] : [req.complexId],
  );
  // gestionable / motivo: what the CURRENT user may do with each row (the UI hides or disables the actions; the API
  // enforces the same rule on every endpoint)
  const perms = await rolePermMap(pool, rows.map((r) => r.role_id));
  res.json(rows.map((r) => {
    const why = r.id === req.user.id ? 'Es su propio usuario' : manageBlock(req, r.rol, perms.get(r.role_id));
    return { ...r, role_sistema: Boolean(r.role_sistema), es_yo: r.id === req.user.id, gestionable: !why, motivo_no_gestionable: why };
  }));
}

/** Creation of OPERARIO / CLIENTE / PUNTO_VENTA / ADMIN_COMPLEJO users in the active complex. */
export async function create(req, res) {
  requireFields(req.body, ['nombre', 'email', 'password', 'rol']);
  const { password, rol } = req.body;
  if (!SCOPES.includes(rol)) throw new HttpError(400, 'Rol inválido');
  const email = cleanEmail(req.body.email);
  const nombre = reqText(req.body.nombre, 'El nombre', 120);
  assertPasswordPolicy(password, email);
  if (rol === 'CLIENTE') requireFields(req.body, ['sales_channel_id', 'razon_social', 'cuit']);
  if (rol === 'PUNTO_VENTA') requireFields(req.body, ['point_of_sale_id']);

  const id = await withTransaction(async (conn) => {
    await assertUniqueEmail(conn, email);
    let posId = null;
    if (rol === 'PUNTO_VENTA') {
      await assertOwned(conn, 'points_of_sale', req.body.point_of_sale_id, req.complexId, 'Punto de venta');
      posId = Number(req.body.point_of_sale_id);
    }
    const roleId = req.body.role_id
      ? await assertRoleFor(conn, req.complexId, rol, Number(req.body.role_id))
      : await defaultRoleId(conn, req.complexId, rol);
    await assertGrantable(conn, req, rol, roleId);
    const hash = await hashPassword(password);
    const [r] = await conn.query(
      'INSERT INTO users (complex_id, point_of_sale_id, role_id, nombre, apellido, email, telefono, password_hash, rol) VALUES (?,?,?,?,?,?,?,?,?)',
      [req.complexId, posId, roleId, nombre, optText(req.body.apellido, 120), email, optText(req.body.telefono, 40), hash, rol],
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

/** Locks a user of the complex and checks that the current user may manage it. */
async function lockManaged(conn, req, id, { allowSelf = false } = {}) {
  const [[u]] = await conn.query('SELECT * FROM users WHERE id = ? AND complex_id = ? FOR UPDATE', [id, req.complexId]);
  if (!u) throw new HttpError(404, 'Usuario no encontrado');
  if (!allowSelf || u.id !== req.user.id) {
    const why = manageBlock(req, u.rol, (await rolePermMap(conn, [u.role_id])).get(u.role_id));
    if (why) throw new HttpError(403, why);
  }
  return u;
}

/**
 * Full edition: nombre, apellido, email, teléfono, estado, scope (rol), role, punto de venta, contraseña (optional)
 * and, for B2B customers, their account data. Only the fields sent are changed.
 * Own user: only personal data (nombre, apellido, email, teléfono); access and password use their own flows.
 */
export async function update(req, res) {
  const b = req.body || {};
  const id = Number(req.params.id);
  const self = id === req.user.id;
  const out = await withTransaction(async (conn) => {
    const u = await lockManaged(conn, req, id, { allowSelf: true });
    if (self && ['rol', 'role_id', 'activo', 'point_of_sale_id', 'password'].some((k) => b[k] !== undefined && String(b[k]) !== String(u[k] ?? ''))) {
      if (b.password) throw new HttpError(400, 'Para su propia contraseña use "Cambiar mi contraseña"');
      throw new HttpError(400, 'No puede cambiar su propio rol, estado ni punto de venta');
    }
    const next = {
      nombre: b.nombre !== undefined ? reqText(b.nombre, 'El nombre', 120) : u.nombre,
      apellido: b.apellido !== undefined ? optText(b.apellido, 120) : u.apellido,
      email: b.email !== undefined ? cleanEmail(b.email) : u.email,
      telefono: b.telefono !== undefined ? optText(b.telefono, 40) : u.telefono,
      activo: b.activo !== undefined ? Number(Boolean(b.activo)) : u.activo,
      rol: b.rol !== undefined ? b.rol : u.rol,
      role_id: u.role_id,
      point_of_sale_id: u.point_of_sale_id,
    };
    if (next.email !== u.email) await assertUniqueEmail(conn, next.email, u.id);

    // Scope: staff scopes are interchangeable; a B2B customer stays a customer (its account, orders and prices)
    if (!SCOPES.includes(next.rol)) throw new HttpError(400, 'Rol inválido');
    if ((u.rol === 'CLIENTE') !== (next.rol === 'CLIENTE')) throw new HttpError(422, 'Un cliente no puede convertirse en usuario interno (ni al revés): cree un usuario nuevo');
    if (next.rol === 'PUNTO_VENTA') {
      const pos = b.point_of_sale_id !== undefined ? b.point_of_sale_id : u.point_of_sale_id;
      if (!pos) throw new HttpError(400, 'Seleccione el punto de venta del usuario');
      await assertOwned(conn, 'points_of_sale', pos, req.complexId, 'Punto de venta');
      next.point_of_sale_id = Number(pos);
    } else next.point_of_sale_id = null;

    // Role: explicit, or the default of the new scope when the current one does not fit it
    if (next.rol !== 'CLIENTE') {
      if (b.role_id !== undefined && b.role_id !== null && b.role_id !== '') next.role_id = await assertRoleFor(conn, req.complexId, next.rol, Number(b.role_id));
      else if (next.rol !== u.rol) {
        const [[cur]] = await conn.query('SELECT ambito FROM roles WHERE id = ?', [u.role_id || 0]);
        next.role_id = cur && SCOPE_AMBITOS[next.rol].includes(cur.ambito) ? u.role_id : await defaultRoleId(conn, req.complexId, next.rol);
      }
      if (next.role_id !== u.role_id || next.rol !== u.rol) await assertGrantable(conn, req, next.rol, next.role_id);
    }

    // The last Administrador General can be neither deactivated nor demoted
    if (!next.activo || next.role_id !== u.role_id || next.rol !== u.rol) {
      await assertNotLastAdmin(conn, req.complexId, u, !next.activo ? 'desactivarlo' : 'cambiarle el rol');
    }

    let password = null;
    if (b.password) { assertPasswordPolicy(b.password, next.email); password = await hashPassword(b.password); }
    // Revoke open sessions when the credentials or the scope change, or when the user is deactivated
    const revoke = Boolean(password) || next.rol !== u.rol || next.point_of_sale_id !== u.point_of_sale_id || (u.activo && !next.activo);

    await conn.query(
      `UPDATE users SET nombre = ?, apellido = ?, email = ?, telefono = ?, activo = ?, rol = ?, role_id = ?, point_of_sale_id = ?
              ${password ? ', password_hash = ?' : ''}${revoke ? ', sesion_version = sesion_version + 1' : ''} WHERE id = ?`,
      [next.nombre, next.apellido, next.email, next.telefono, next.activo, next.rol, next.role_id, next.point_of_sale_id, ...(password ? [password] : []), u.id]);

    let cuenta = false;
    if (u.rol === 'CLIENTE' && ['razon_social', 'cuit', 'sales_channel_id', 'direccion_entrega'].some((k) => b[k] !== undefined)) {
      const [[ca]] = await conn.query('SELECT * FROM client_accounts WHERE user_id = ? FOR UPDATE', [u.id]);
      if (ca) {
        const acc = {
          razon_social: b.razon_social !== undefined ? reqText(b.razon_social, 'La razón social', 160) : ca.razon_social,
          cuit: b.cuit !== undefined ? reqText(b.cuit, 'El CUIT', 20) : ca.cuit,
          sales_channel_id: b.sales_channel_id !== undefined ? Number(b.sales_channel_id) : ca.sales_channel_id,
          direccion_entrega: b.direccion_entrega !== undefined ? optText(b.direccion_entrega, 255) : ca.direccion_entrega,
        };
        const [ch] = await conn.query('SELECT id FROM sales_channels WHERE id = ? AND complex_id = ?', [acc.sales_channel_id, req.complexId]);
        if (!ch.length) throw new HttpError(400, 'Canal inválido');
        await conn.query('UPDATE client_accounts SET razon_social = ?, cuit = ?, sales_channel_id = ?, direccion_entrega = ? WHERE user_id = ?',
          [acc.razon_social, acc.cuit, acc.sales_channel_id, acc.direccion_entrega, u.id]);
        cuenta = await auditChange(conn, req, { entidad: 'client_account', entidadId: u.id, before: ca, after: acc });
      }
    }

    const changed = await auditChange(conn, req, {
      entidad: 'user', entidadId: u.id, accion: next.role_id !== u.role_id || next.rol !== u.rol ? 'CAMBIO_ROL' : 'MODIFICACION',
      before: u, after: next, fields: ['nombre', 'apellido', 'email', 'telefono', 'activo', 'rol', 'role_id', 'point_of_sale_id'],
    });
    // The password value is never audited, only the fact
    if (password) await audit(conn, req, { entidad: 'user', entidadId: u.id, accion: 'BLANQUEO_CONTRASENA' });
    return { cambios: changed || cuenta || Boolean(password), sesiones_cerradas: revoke };
  });
  res.json({ ok: true, ...out });
}

export async function setRole(req, res) {
  await withTransaction(async (conn) => {
    const user = await lockManaged(conn, req, Number(req.params.id));
    if (user.id === req.user.id) throw new HttpError(400, 'No puede cambiar su propio rol');
    const roleId = await assertRoleFor(conn, req.complexId, user.rol, Number(req.body.role_id));
    await assertGrantable(conn, req, user.rol, roleId);
    if (roleId !== user.role_id) await assertNotLastAdmin(conn, req.complexId, user, 'cambiarle el rol');
    await conn.query('UPDATE users SET role_id = ? WHERE id = ?', [roleId, user.id]);
    await audit(conn, req, { entidad: 'user', entidadId: user.id, accion: 'CAMBIO_ROL', valorAnterior: { role_id: user.role_id }, valorNuevo: { role_id: roleId } });
  });
  res.json({ ok: true });
}

export async function setActive(req, res) {
  if (Number(req.params.id) === req.user.id) throw new HttpError(400, 'No puede desactivarse a sí mismo');
  const activo = Number(Boolean(req.body.activo));
  await withTransaction(async (conn) => {
    const u = await lockManaged(conn, req, Number(req.params.id));
    if (!activo) await assertNotLastAdmin(conn, req.complexId, u, 'desactivarlo');
    await conn.query(`UPDATE users SET activo = ?${!activo && u.activo ? ', sesion_version = sesion_version + 1' : ''} WHERE id = ?`, [activo, u.id]);
    await audit(conn, req, { entidad: 'user', entidadId: u.id, accion: activo ? 'ACTIVACION' : 'DESACTIVACION', valorNuevo: { activo } });
  });
  res.json({ ok: true });
}

/** Password reset by an administrator (not for oneself: use "Cambiar mi contraseña"). Closes the user's sessions. */
export async function resetPassword(req, res) {
  if (Number(req.params.id) === req.user.id) throw new HttpError(400, 'Use "Cambiar mi contraseña"');
  await withTransaction(async (conn) => {
    const u = await lockManaged(conn, req, Number(req.params.id));
    assertPasswordPolicy(req.body?.password, u.email);
    await conn.query('UPDATE users SET password_hash = ?, sesion_version = sesion_version + 1 WHERE id = ?', [await hashPassword(req.body.password), u.id]);
    await audit(conn, req, { entidad: 'user', entidadId: u.id, accion: 'BLANQUEO_CONTRASENA' });
  });
  res.json({ ok: true });
}

// ------------------------------------------------------------------ Definitive deletion

/** Readable name of the operational records that reference a user (any table with a FK to users is checked). */
const DEP_LABELS = {
  sales: 'Ventas', payments: 'Cobros y pagos', cash_sessions: 'Cajas (aperturas / cierres)', cash_expenses: 'Gastos de caja', cash_movements: 'Ingresos y retiros de caja',
  customer_ledger: 'Movimientos de cuenta corriente', customers: 'Clientes dados de alta', orders: 'Pedidos',
  transfers: 'Transferencias', stock_movements: 'Movimientos de stock', receptions: 'Recepciones', product_returns: 'Reingresos',
  product_imports: 'Importaciones de artículos', pos_controls: 'Revisiones de control operativo',
  authorization_codes: 'Códigos de autorización', location_replenishment_tasks: 'Tareas de reabastecimiento',
  catalog_requests: 'Solicitudes del catálogo', audit_log: 'Historial de auditoría',
};
// Rows that belong to the user itself and go with it (ON DELETE CASCADE)
const OWNED = new Set(['client_accounts']);

/**
 * Records that would lose their author if the user were deleted. Discovered from information_schema (every FK to
 * users), so a table added in the future is covered without touching this code. The audit trail written BY the user
 * counts as history (denied-access entries do not: they are noise, not operations).
 */
async function dependencies(conn, userId) {
  const [fks] = await conn.query(
    `SELECT k.TABLE_NAME AS t, k.COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE k
      WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'users' AND k.REFERENCED_COLUMN_NAME = 'id'`);
  const byTable = new Map();
  for (const { t, c } of fks) {
    if (OWNED.has(t)) continue;
    const extra = t === 'audit_log' ? " AND accion <> 'ACCESO_DENEGADO'" : '';
    const [[r]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${t}\` WHERE \`${c}\` = ?${extra}`, [userId]);
    if (Number(r.n)) byTable.set(t, (byTable.get(t) || 0) + Number(r.n));
  }
  return [...byTable].map(([tabla, n]) => ({ tabla, descripcion: DEP_LABELS[tabla] || tabla, registros: n }));
}

/** Dependencies of a user (to explain in the confirmation dialog whether it can be deleted). */
export async function deletionCheck(req, res) {
  const conn = await pool.getConnection();
  try {
    const [[u]] = await conn.query('SELECT id FROM users WHERE id = ? AND complex_id = ?', [req.params.id, req.complexId]);
    if (!u) throw new HttpError(404, 'Usuario no encontrado');
    const deps = await dependencies(conn, u.id);
    res.json({ eliminable: !deps.length, dependencias: deps });
  } finally { conn.release(); }
}

/**
 * DEFINITIVE deletion. Only for users WITHOUT operational history: sales, cash sessions, stock movements… keep the
 * user as their author forever (accounting / audit integrity) — such a user is deactivated instead (409 with the list).
 * Never the current user, never the last active Administrador General, never someone with more permissions.
 */
export async function remove(req, res) {
  const id = Number(req.params.id);
  if (id === req.user.id) throw new HttpError(400, 'No puede eliminar su propio usuario');
  await withTransaction(async (conn) => {
    const u = await lockManaged(conn, req, id);
    await assertNotLastAdmin(conn, req.complexId, u, 'eliminarlo');
    const deps = await dependencies(conn, u.id);
    if (deps.length) {
      throw new HttpError(409, `No se puede eliminar: el usuario tiene registros operativos (${deps.map((d) => `${d.descripcion}: ${d.registros}`).join(', ')}). Desactívelo para conservar el historial.`, { dependencias: deps });
    }
    // Snapshot BEFORE deleting (the audit row keeps who it was; the password hash is never stored)
    await audit(conn, req, { entidad: 'user', entidadId: u.id, accion: 'ELIMINACION', estadoAnterior: u.activo ? 'ACTIVO' : 'INACTIVO',
      valorAnterior: { nombre: u.nombre, apellido: u.apellido, email: u.email, telefono: u.telefono, rol: u.rol, role_id: u.role_id, point_of_sale_id: u.point_of_sale_id } });
    await conn.query('DELETE FROM users WHERE id = ?', [u.id]); // client_accounts: ON DELETE CASCADE
  });
  res.json({ ok: true });
}

/**
 * Active wholesale customers (CLIENTE users) for the "Cargar pedido" selector: GET /clients/lookup?q=&limit=
 * Smart search (tokens in any order, accents ignored) over first name, surname, company name, tax id (CUIT/document),
 * phone and email. Without text it returns the first page alphabetically, so the selector lists customers at once.
 * Only what the selector shows (never password hashes, roles or permissions). Index: ix_users_complex_rol (migration 024).
 */
export async function clientLookup(req, res) {
  const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 30));
  const where = ["u.complex_id = ?", "u.rol = 'CLIENTE'", 'u.activo = 1'];
  const params = [req.complexId];
  const s = applySearch(where, params, String(req.query.q || '').slice(0, 200),
    ['u.nombre', 'u.apellido', 'ca.razon_social', 'ca.cuit', 'u.telefono', 'u.email']);
  const rows = await query(
    `SELECT u.id, u.nombre, u.apellido, u.email, u.telefono, ca.razon_social, ca.cuit, ca.direccion_entrega AS direccion,
            ca.sales_channel_id, sc.nombre AS canal_nombre
       FROM users u JOIN client_accounts ca ON ca.user_id = u.id
       JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      WHERE ${where.join(' AND ')}
      ORDER BY ${s.orderBy}ca.razon_social, u.id LIMIT ${limit + 1}`, [...params, ...s.orderParams]);
  res.json({ items: rows.slice(0, limit), mas: rows.length > limit });
}
