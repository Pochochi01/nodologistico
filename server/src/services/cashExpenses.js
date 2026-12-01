import { HttpError } from '../utils/http.js';
import { round2 } from '../utils/items.js';
import { audit } from './audit.js';
import { deleteImageFiles, imageUrls, storeImage } from './media.js';
import { assertPosScope, openSessionFor } from './pos.js';

/**
 * Operating expenses of a cash session (table cash_expenses, spec "caja_gastos").
 *  - Only while the session is OPEN: create, edit, delete. Once closed they are locked (API + DB triggers)
 *    and are part of the settlement. They reduce the expected collection: services/cashSession.js.
 *  - Optional receipt image: same pipeline as the system images (services/media.js: multer in memory,
 *    real-format validation, size limit MAX_UPLOAD_SIZE, sharp re-encoding without EXIF; files in /uploads/<complex>/).
 *  - Every change is audited (entity cash_expense).
 * Concurrency: every operation locks the register row (same lock as sales and closing) → an expense can never
 * slip into a session that is being closed.
 */
const MAX_MONTO = 100_000_000;

export function expenseRow(complexId, e) {
  return e && { ...e, comprobante_url: imageUrls(complexId, e.comprobante) };
}

/** Validates and normalizes the fields (create = all required; update = only the ones sent). */
function parse(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.concepto !== undefined) {
    const c = String(body.concepto ?? '').trim();
    if (!c) throw new HttpError(400, 'Indique el concepto del gasto');
    if (c.length > 160) throw new HttpError(400, 'Concepto: máximo 160 caracteres');
    out.concepto = c;
  }
  if (!partial || body.monto !== undefined) {
    const m = round2(String(body.monto ?? '').replace(',', '.'));
    if (!(m > 0) || m > MAX_MONTO) throw new HttpError(400, 'El importe debe ser mayor a 0');
    out.monto = m;
  }
  if (body.observaciones !== undefined) {
    const o = String(body.observaciones ?? '').trim();
    if (o.length > 500) throw new HttpError(400, 'Observaciones: máximo 500 caracteres');
    out.observaciones = o || null;
  }
  if (body.fecha !== undefined && body.fecha !== '') {
    const raw = String(body.fecha).replace('T', ' ').slice(0, 19);
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(raw) || Number.isNaN(new Date(raw.replace(' ', 'T')).getTime())) {
      throw new HttpError(400, 'Fecha y hora del gasto inválidas');
    }
    out.fecha = raw.length === 16 ? `${raw}:00` : raw;
  }
  return out;
}

/** The date must fall within the open session (tolerance for the client/server clock and time zone). */
async function assertDate(conn, session, fecha) {
  if (!fecha) return;
  const [[ok]] = await conn.query('SELECT ? >= ? - INTERVAL 12 HOUR AND ? <= NOW() + INTERVAL 12 HOUR AS ok', [fecha, session.abierta_at, fecha]);
  if (!ok.ok) throw new HttpError(400, 'La fecha del gasto debe corresponder a la caja abierta');
}

/** Loads an expense of the complex with its register locked; validates PV scope and that the session is open. */
async function lockExpense(conn, req, id) {
  const [[e]] = await conn.query(
    `SELECT e.*, cs.register_id, cs.cerrada_at FROM cash_expenses e JOIN cash_sessions cs ON cs.id = e.cash_session_id
      WHERE e.id = ? AND e.complex_id = ?`, [id, req.complexId]);
  if (!e) throw new HttpError(404, 'Gasto no encontrado');
  await assertPosScope(conn, req, e.point_of_sale_id);
  await conn.query('SELECT id FROM cash_registers WHERE id = ? FOR UPDATE', [e.register_id]);
  const [[s]] = await conn.query('SELECT cerrada_at FROM cash_sessions WHERE id = ?', [e.cash_session_id]);
  if (s.cerrada_at) throw new HttpError(409, 'La caja está cerrada: el gasto ya forma parte de la rendición y no puede modificarse');
  return e;
}

/** Expenses of the OPEN session of a register (PV screen) — returns { session, gastos, total }. Read only (no locks). */
export async function listOpen(db, req, registerId) {
  const [[reg]] = await db.query(
    `SELECT r.id, r.nombre, r.point_of_sale_id FROM cash_registers r JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
      WHERE r.id = ? AND pos.complex_id = ?`, [registerId, req.complexId]);
  if (!reg) throw new HttpError(404, 'Caja no encontrada');
  await assertPosScope(db, req, reg.point_of_sale_id);
  const [[session]] = await db.query('SELECT id, abierta_at FROM cash_sessions WHERE register_id = ? AND cerrada_at IS NULL', [reg.id]);
  if (!session) return { session: null, gastos: [], total: 0 };
  const gastos = await listBySession(db, req.complexId, session.id);
  return { session: { id: session.id, abierta_at: session.abierta_at, register_id: reg.id, caja: reg.nombre }, gastos, total: round2(gastos.reduce((a, g) => a + Number(g.monto), 0)) };
}

export async function listBySession(db, complexId, sessionId) {
  const [rows] = await db.query(
    `SELECT e.id, e.cash_session_id, e.point_of_sale_id, e.fecha, e.concepto, e.observaciones, e.monto, e.comprobante, e.created_at, e.updated_at,
            u.nombre AS usuario
       FROM cash_expenses e JOIN users u ON u.id = e.user_id
      WHERE e.cash_session_id = ? AND e.complex_id = ? ORDER BY e.fecha DESC, e.id DESC`, [sessionId, complexId]);
  return rows.map((e) => expenseRow(complexId, e));
}

/** Creates an expense in the open session of the register. `file` = optional receipt (multer buffer). */
export async function createExpense(conn, req, registerId, body, file) {
  const { session, pos } = await openSessionFor(conn, req, registerId);
  const data = parse(body);
  await assertDate(conn, session, data.fecha);
  let comprobante = null;
  if (file?.buffer) comprobante = await storeImage(file.buffer, req.complexId, 'comprobante');
  try {
    const [r] = await conn.query(
      `INSERT INTO cash_expenses (complex_id, point_of_sale_id, cash_session_id, user_id, fecha, concepto, observaciones, monto, comprobante)
       VALUES (?,?,?,?,COALESCE(?, NOW()),?,?,?,?)`,
      [req.complexId, pos.id, session.id, req.user.id, data.fecha || null, data.concepto, data.observaciones ?? null, data.monto, comprobante]);
    await audit(conn, req, { entidad: 'cash_expense', entidadId: r.insertId, accion: 'CREACION',
      valorNuevo: { cash_session_id: session.id, concepto: data.concepto, monto: data.monto, fecha: data.fecha || 'NOW', comprobante: Boolean(comprobante) } });
    return { id: r.insertId, comprobante, cleanup: null };
  } catch (e) {
    if (comprobante) await deleteImageFiles(req.complexId, comprobante);
    throw e;
  }
}

/** Edits an expense (session open). New receipt replaces the old one; quitar_comprobante removes it. */
export async function updateExpense(conn, req, id, body, file) {
  const e = await lockExpense(conn, req, id);
  const data = parse(body, { partial: true });
  if (data.fecha) {
    const [[s]] = await conn.query('SELECT abierta_at FROM cash_sessions WHERE id = ?', [e.cash_session_id]);
    await assertDate(conn, s, data.fecha);
  }
  let comprobante = e.comprobante;
  let newFile = null;
  if (file?.buffer) { newFile = await storeImage(file.buffer, req.complexId, 'comprobante'); comprobante = newFile; } else if (['1', 'true', true].includes(body.quitar_comprobante)) comprobante = null;
  const next = { concepto: e.concepto, monto: Number(e.monto), observaciones: e.observaciones, fecha: e.fecha, ...data, comprobante };
  try {
    await conn.query('UPDATE cash_expenses SET concepto = ?, monto = ?, observaciones = ?, fecha = ?, comprobante = ? WHERE id = ?',
      [next.concepto, next.monto, next.observaciones, next.fecha, comprobante, id]);
    const prev = { concepto: e.concepto, monto: Number(e.monto), observaciones: e.observaciones, fecha: e.fecha, comprobante: e.comprobante };
    const changed = Object.keys(prev).filter((k) => String(prev[k] ?? '') !== String(next[k] ?? ''));
    if (changed.length) {
      await audit(conn, req, { entidad: 'cash_expense', entidadId: id, accion: 'MODIFICACION',
        valorAnterior: Object.fromEntries(changed.map((k) => [k, prev[k]])), valorNuevo: Object.fromEntries(changed.map((k) => [k, next[k]])) });
    }
  } catch (err) {
    if (newFile) await deleteImageFiles(req.complexId, newFile);
    throw err;
  }
  // The old file is deleted only after the commit (caller)
  return { id, cleanup: e.comprobante && e.comprobante !== comprobante ? e.comprobante : null };
}

/** Deletes an expense (session open). The receipt file is deleted after the commit. */
export async function deleteExpense(conn, req, id) {
  const e = await lockExpense(conn, req, id);
  await conn.query('DELETE FROM cash_expenses WHERE id = ?', [id]);
  await audit(conn, req, { entidad: 'cash_expense', entidadId: id, accion: 'ELIMINACION',
    valorAnterior: { cash_session_id: e.cash_session_id, concepto: e.concepto, monto: Number(e.monto), fecha: e.fecha, comprobante: e.comprobante } });
  return { id, cleanup: e.comprobante };
}
