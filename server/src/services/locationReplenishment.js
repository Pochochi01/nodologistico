import { HttpError } from '../utils/http.js';
import { ROTATION_ORDER, assertLocationAccepts, getPolicy, moveBetweenLocations, planFromDepot, recordMovements } from './stock.js';

/**
 * Reabastecimiento de ubicaciones (Módulo 8). Un "slot de picking" es una ubicación con producto fijo
 * (storage_locations.product_id) y stock_minimo. Cuando su stock cae bajo el mínimo se genera una tarea
 * PENDIENTE con cantidad sugerida = máximo − actual (o mínimo − actual si no hay máximo).
 * El origen se elige en el momento de ejecutar, con la política FIFO/FEFO del complejo (lo que debe salir primero
 * es lo que baja a picking). Nunca genera movimientos por sí sola: solo tareas.
 */

/**
 * Crea tareas para slots bajo mínimo. Si ya hay una PENDIENTE para el slot, actualiza su cantidad a la necesidad
 * actual (el índice único de pendientes evita duplicados). `locationIds` limita la revisión (p. ej. tras un despacho).
 * @returns cantidad de tareas NUEVAS
 */
export async function generateTasks(conn, { complexId, userId = null, locationIds = null, origen = 'AUTOMATICA' }) {
  if (locationIds && !locationIds.length) return 0;
  const countPending = async () => Number((await conn.query(
    `SELECT COUNT(*) AS n FROM location_replenishment_tasks WHERE complex_id = ? AND estado = 'PENDIENTE'`, [complexId]))[0][0].n);
  const before = await countPending();
  await conn.query(
    `INSERT INTO location_replenishment_tasks (complex_id, location_id, product_id, cantidad_sugerida, origen, creada_por)
     SELECT sl.complex_id, sl.id, sl.product_id,
            COALESCE(sl.stock_maximo, sl.stock_minimo) - COALESCE(cur.actual, 0), ?, ?
       FROM storage_locations sl
       LEFT JOIN (SELECT bl.location_id, b.product_id, SUM(bl.cantidad) AS actual
                    FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id
                   WHERE bl.deleted_at IS NULL GROUP BY bl.location_id, b.product_id) cur
              ON cur.location_id = sl.id AND cur.product_id = sl.product_id
      WHERE sl.complex_id = ? AND sl.product_id IS NOT NULL AND sl.stock_minimo IS NOT NULL
        AND sl.deleted_at IS NULL AND sl.activo = 1 AND sl.estado_operativo = 'HABILITADA'
        AND COALESCE(cur.actual, 0) < sl.stock_minimo
        ${locationIds ? 'AND sl.id IN (?)' : ''}
     ON DUPLICATE KEY UPDATE cantidad_sugerida = VALUES(cantidad_sugerida)`,
    locationIds ? [origen, userId, complexId, locationIds] : [origen, userId, complexId],
  );
  return (await countPending()) - before;
}

/** Necesidad actual de un slot: (máximo ?? mínimo) − stock del producto en la ubicación. */
async function currentNeed(conn, locationId, productId) {
  const [[r]] = await conn.query(
    `SELECT COALESCE(sl.stock_maximo, sl.stock_minimo) - COALESCE(SUM(bl.cantidad), 0) AS necesidad
       FROM storage_locations sl
       LEFT JOIN batch_locations bl ON bl.location_id = sl.id AND bl.deleted_at IS NULL
        AND bl.batch_id IN (SELECT id FROM inventory_batches WHERE product_id = ?)
      WHERE sl.id = ? GROUP BY sl.id`, [productId, locationId]);
  return Number(r?.necesidad || 0);
}

/**
 * Tareas con su plan de origen sugerido. Una sola consulta de candidatos para todos los productos (sin N+1);
 * el reparto se simula en memoria descontando lo ya asignado a tareas anteriores.
 */
export async function listTasksWithPlan(conn, { complexId, estado = 'PENDIENTE' }) {
  const [tasks] = await conn.query(
    `SELECT t.id, t.location_id, t.product_id, t.cantidad_sugerida, t.cantidad_movida, t.estado, t.origen, t.observacion,
            t.created_at, t.resuelta_at, sl.codigo AS destino, sl.stock_minimo, sl.stock_maximo, sl.capacidad,
            p.sku, p.nombre_producto, uc.nombre AS creada_por, ur.nombre AS resuelta_por,
            (SELECT COALESCE(SUM(bl.cantidad),0) FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id
              WHERE bl.location_id = t.location_id AND b.product_id = t.product_id AND bl.deleted_at IS NULL) AS actual
       FROM location_replenishment_tasks t
       JOIN storage_locations sl ON sl.id = t.location_id
       JOIN products p ON p.id = t.product_id
       LEFT JOIN users uc ON uc.id = t.creada_por
       LEFT JOIN users ur ON ur.id = t.resuelta_por
      WHERE t.complex_id = ? ${estado ? 'AND t.estado = ?' : ''}
      ORDER BY t.estado = 'PENDIENTE' DESC, t.created_at ${estado === 'PENDIENTE' ? 'ASC' : 'DESC'}
      LIMIT 300`,
    estado ? [complexId, estado] : [complexId]);
  const pending = tasks.filter((t) => t.estado === 'PENDIENTE');
  if (!pending.length) return tasks;

  const pol = await getPolicy(conn, complexId);
  const [cands] = await conn.query(
    `SELECT bl.id, bl.location_id, b.product_id, bl.cantidad - bl.cantidad_reservada AS libre, b.numero_lote, b.fecha_vencimiento, sl.codigo
       FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
      WHERE sl.complex_id = ? AND b.product_id IN (?) AND bl.cantidad > bl.cantidad_reservada AND bl.deleted_at IS NULL
        AND sl.deleted_at IS NULL AND sl.activo = 1 AND sl.estado_operativo = 'HABILITADA'
        ${pol.bloquearVencidos ? 'AND (b.fecha_vencimiento IS NULL OR b.fecha_vencimiento >= CURDATE())' : ''}
      ORDER BY ${ROTATION_ORDER[pol.metodo]}`,
    [complexId, [...new Set(pending.map((t) => t.product_id))]]);
  const left = new Map(cands.map((c) => [c.id, c.libre]));
  for (const t of pending) {
    let need = t.cantidad_sugerida;
    t.origenes = [];
    for (const c of cands) {
      if (need === 0) break;
      if (c.product_id !== t.product_id || c.location_id === t.location_id) continue;
      const take = Math.min(need, left.get(c.id));
      if (take <= 0) continue;
      t.origenes.push({ ubicacion: c.codigo, lote: c.numero_lote, vencimiento: c.fecha_vencimiento, cantidad: take });
      left.set(c.id, left.get(c.id) - take);
      need -= take;
    }
    t.cubre = t.cantidad_sugerida - need;
  }
  return tasks;
}

/**
 * Ejecuta una tarea: mueve desde los orígenes (FIFO/FEFO) al slot, limitado por la capacidad del destino.
 * Si no hay nada para mover → 409. Si se mueve menos de lo sugerido, la tarea se completa con la cantidad real.
 */
export async function executeTask(conn, { complexId, taskId, userId, cantidad }) {
  const [[t]] = await conn.query(
    `SELECT t.*, sl.capacidad FROM location_replenishment_tasks t JOIN storage_locations sl ON sl.id = t.location_id
      WHERE t.id = ? AND t.complex_id = ? FOR UPDATE`, [taskId, complexId]);
  if (!t) throw new HttpError(404, 'Tarea no encontrada');
  if (t.estado !== 'PENDIENTE') throw new HttpError(409, `La tarea ya está ${t.estado.toLowerCase()}`);
  // La necesidad se recalcula al ejecutar: el slot pudo haber cambiado desde que se generó la tarea
  const necesidad = await currentNeed(conn, t.location_id, t.product_id);
  if (!cantidad && necesidad <= 0) {
    await conn.query(`UPDATE location_replenishment_tasks SET estado = 'COMPLETADA', resuelta_por = ?, resuelta_at = NOW(), observacion = 'Ya no era necesaria' WHERE id = ?`, [userId, t.id]);
    return { task: t, movido: 0, plan: [] };
  }
  t.cantidad_sugerida = Math.max(necesidad, 1);
  let objetivo = cantidad ? Number(cantidad) : t.cantidad_sugerida;
  if (!Number.isInteger(objetivo) || objetivo <= 0) throw new HttpError(400, 'Cantidad inválida');

  await assertLocationAccepts(conn, { complexId, locationId: t.location_id, cantidad: 0 });
  if (t.capacidad !== null) {
    const [[occ]] = await conn.query('SELECT COALESCE(SUM(cantidad),0) AS o FROM batch_locations WHERE location_id = ? AND deleted_at IS NULL', [t.location_id]);
    objetivo = Math.min(objetivo, t.capacidad - Number(occ.o));
    if (objetivo <= 0) throw new HttpError(409, 'La ubicación destino no tiene capacidad libre');
  }
  const { plan } = await planFromDepot(conn, { complexId, productId: t.product_id, cantidad: objetivo, lock: true, excludeLocationId: t.location_id });
  const movido = plan.reduce((a, p) => a + p.cantidad, 0);
  if (!movido) throw new HttpError(409, 'No hay stock disponible en otras ubicaciones para reabastecer');

  const movs = [];
  for (const p of plan) {
    await moveBetweenLocations(conn, { complexId, blId: p.bl_id, toLocationId: t.location_id, cantidad: p.cantidad });
    const obs = `Reabastecimiento tarea #${t.id}`;
    movs.push({ tipo: 'TRANSFERENCIA', product_id: t.product_id, batch_id: p.batch_id, location_id: p.location_id, cantidad: -p.cantidad, task_id: t.id, observacion: obs });
    movs.push({ tipo: 'TRANSFERENCIA', product_id: t.product_id, batch_id: p.batch_id, location_id: t.location_id, cantidad: p.cantidad, task_id: t.id, observacion: obs });
  }
  await recordMovements(conn, { complexId, userId }, movs);
  await conn.query(
    `UPDATE location_replenishment_tasks SET estado = 'COMPLETADA', cantidad_movida = ?, resuelta_por = ?, resuelta_at = NOW(),
            observacion = ? WHERE id = ?`,
    [movido, userId, movido < t.cantidad_sugerida ? `Parcial: ${movido} de ${t.cantidad_sugerida} (stock o capacidad insuficiente)` : null, t.id]);
  return { task: t, movido, plan };
}
