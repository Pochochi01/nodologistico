import { pool, withTransaction } from '../config/db.js';
import { invalidate } from '../services/cache.js';
import { HttpError } from '../utils/http.js';
import { audit } from '../services/audit.js';
import { emitEvent } from '../services/events.js';
import { executeTask, generateTasks, listTasksWithPlan } from '../services/locationReplenishment.js';

/** Logística → Reabastecimiento de ubicaciones. ?estado=PENDIENTE|COMPLETADA|CANCELADA|'' (todas) */
export async function list(req, res) {
  const estado = req.query.estado === undefined ? 'PENDIENTE' : String(req.query.estado);
  res.json(await listTasksWithPlan(pool, { complexId: req.complexId, estado: estado || null }));
}

/** Revisa todos los slots y crea las tareas faltantes (idempotente). */
export async function generate(req, res) {
  const creadas = await withTransaction(async (conn) => {
    const n = await generateTasks(conn, { complexId: req.complexId, userId: req.user.id, origen: 'MANUAL' });
    if (n) await audit(conn, req, { entidad: 'location_task', entidadId: 0, accion: 'GENERACION', detalle: { creadas: n } });
    return n;
  });
  if (creadas) emitEvent(req.complexId, { entity: 'stock', type: 'tasks' });
  invalidate(`complex:${req.complexId}:`);
  res.json({ creadas });
}

export async function execute(req, res) {
  const r = await withTransaction(async (conn) => {
    const out = await executeTask(conn, { complexId: req.complexId, taskId: Number(req.params.id), userId: req.user.id, cantidad: req.body?.cantidad });
    await audit(conn, req, { entidad: 'location_task', entidadId: out.task.id, accion: 'EJECUCION', estadoAnterior: 'PENDIENTE', estadoNuevo: 'COMPLETADA',
      detalle: { movido: out.movido, sugerido: out.task.cantidad_sugerida, origenes: out.plan.map((p) => ({ ubicacion: p.codigo, lote: p.numero_lote, cantidad: p.cantidad })) } });
    return out;
  });
  emitEvent(req.complexId, { entity: 'stock', type: 'tasks' });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true, movido: r.movido, origenes: r.plan.map((p) => ({ ubicacion: p.codigo, lote: p.numero_lote, cantidad: p.cantidad })) });
}

export async function cancel(req, res) {
  await withTransaction(async (conn) => {
    const [r] = await conn.query(
      `UPDATE location_replenishment_tasks SET estado = 'CANCELADA', resuelta_por = ?, resuelta_at = NOW(), observacion = ?
        WHERE id = ? AND complex_id = ? AND estado = 'PENDIENTE'`,
      [req.user.id, String(req.body?.motivo || 'Cancelada').slice(0, 255), req.params.id, req.complexId]);
    if (!r.affectedRows) throw new HttpError(404, 'Tarea pendiente no encontrada');
    await audit(conn, req, { entidad: 'location_task', entidadId: Number(req.params.id), accion: 'CANCELACION', estadoAnterior: 'PENDIENTE', estadoNuevo: 'CANCELADA' });
  });
  emitEvent(req.complexId, { entity: 'stock', type: 'tasks' });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}
