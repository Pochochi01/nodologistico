import { pool, withTransaction } from '../config/db.js';
import { emitEvent } from '../services/events.js';
import { deleteImageFiles } from '../services/media.js';
import { createExpense, deleteExpense, listOpen, updateExpense } from '../services/cashExpenses.js';
import { createMovement, listMovements } from '../services/cashMovements.js';

/**
 * Caja → Gastos (PV). Expenses of the OPEN session of a register: list, create, edit, delete.
 * Multipart (field "imagen" = optional receipt) or JSON. Permission gastos.gestionar (routes/index.js).
 * The receipt files replaced/deleted are removed from disk only AFTER the commit.
 */
const notify = (req, registerId) => emitEvent(req.complexId, { entity: 'sale', type: 'expense', register_id: registerId, point_of_sale_id: req.user.point_of_sale_id ?? undefined });

export async function list(req, res) {
  res.json(await listOpen(pool, req, Number(req.params.id)));
}

export async function create(req, res) {
  const out = await withTransaction((conn) => createExpense(conn, req, Number(req.params.id), req.body || {}, req.file));
  notify(req, Number(req.params.id));
  res.status(201).json({ id: out.id });
}

export async function update(req, res) {
  const out = await withTransaction((conn) => updateExpense(conn, req, Number(req.params.id), req.body || {}, req.file));
  if (out.cleanup) await deleteImageFiles(req.complexId, out.cleanup);
  notify(req);
  res.json({ ok: true });
}

export async function remove(req, res) {
  const out = await withTransaction((conn) => deleteExpense(conn, req, Number(req.params.id)));
  if (out.cleanup) await deleteImageFiles(req.complexId, out.cleanup);
  notify(req);
  res.json({ ok: true });
}

// ---- Caja → Ingresos / retiros de efectivo (services/cashMovements.js)
export async function listMovs(req, res) {
  res.json(await listMovements(pool, req, Number(req.params.id)));
}

export async function createMov(req, res) {
  const out = await withTransaction((conn) => createMovement(conn, req, Number(req.params.id), req.body || {}));
  notify(req, Number(req.params.id));
  res.status(201).json(out);
}
