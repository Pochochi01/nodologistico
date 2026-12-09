import { HttpError } from '../utils/http.js';
import { round2 } from '../utils/items.js';
import { audit } from './audit.js';
import { sessionTotal } from './cashSession.js';
import { assertPosScope, openSessionFor } from './pos.js';

/**
 * Manual cash movements of an OPEN cash session (table cash_movements):
 *   INGRESO  cash put into the drawer (change fund top-up, etc.)   → adds to the expected balance
 *   RETIRO   cash taken out of the drawer (deposit, safe drop, etc.) → subtracts from the expected balance
 * Append-only: a mistake is corrected with the opposite movement (the closing is a settlement; nothing is edited).
 * Every movement is audited. Concurrency: same register row lock as sales, expenses and closing (openSessionFor).
 */
export const MOVEMENT_TYPES = { INGRESO: 'INGRESO_CAJA', RETIRO: 'RETIRO_CAJA' };
const MAX_MONTO = 100_000_000;

export async function listMovements(db, req, registerId) {
  const [[reg]] = await db.query(
    `SELECT r.id, r.point_of_sale_id FROM cash_registers r JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
      WHERE r.id = ? AND pos.complex_id = ?`, [registerId, req.complexId]);
  if (!reg) throw new HttpError(404, 'Caja no encontrada');
  await assertPosScope(db, req, reg.point_of_sale_id);
  const [[session]] = await db.query('SELECT id FROM cash_sessions WHERE register_id = ? AND cerrada_at IS NULL', [reg.id]);
  return session ? movementsBySession(db, session.id) : [];
}

export async function movementsBySession(db, sessionId) {
  const [rows] = await db.query(
    `SELECT m.id, m.cash_session_id, m.tipo, m.monto, m.motivo, m.created_at, u.nombre AS usuario
       FROM cash_movements m JOIN users u ON u.id = m.user_id WHERE m.cash_session_id = ? ORDER BY m.id DESC`, [sessionId]);
  return rows;
}

export async function createMovement(conn, req, registerId, body = {}) {
  const tipo = String(body.tipo || '').toUpperCase();
  if (!MOVEMENT_TYPES[tipo]) throw new HttpError(400, 'Tipo de movimiento inválido (INGRESO o RETIRO)');
  const monto = round2(Number(body.monto));
  if (!Number.isFinite(monto) || monto <= 0) throw new HttpError(400, 'El monto debe ser mayor a 0');
  if (monto > MAX_MONTO) throw new HttpError(400, 'Monto fuera de rango');
  const motivo = String(body.motivo ?? '').trim();
  if (!motivo) throw new HttpError(400, 'Indique el motivo del movimiento');
  if (motivo.length > 160) throw new HttpError(400, 'Motivo: máximo 160 caracteres');
  const { session } = await openSessionFor(conn, req, registerId); // locks the register row
  const before = await sessionTotal(conn, session.id);
  if (tipo === 'RETIRO' && monto > before.efectivo_esperado + 0.001) {
    throw new HttpError(422, `No hay suficiente efectivo en la caja: disponible ${before.efectivo_esperado.toFixed(2)}`);
  }
  const [r] = await conn.query('INSERT INTO cash_movements (cash_session_id, tipo, monto, motivo, user_id) VALUES (?,?,?,?,?)',
    [session.id, tipo, monto, motivo, req.user.id]);
  const saldo = round2(before.efectivo_esperado + (tipo === 'INGRESO' ? monto : -monto));
  await audit(conn, req, { entidad: 'cash_movement', entidadId: r.insertId, accion: MOVEMENT_TYPES[tipo],
    valorNuevo: { caja_id: session.id, tipo, monto, motivo, saldo_anterior: before.efectivo_esperado, saldo_disponible: saldo } });
  return { id: r.insertId, saldo_disponible: saldo };
}
