import { logEvent } from '../utils/logger.js';

/**
 * Slots dedicados (ubicaciones con producto fijo: storage_locations.product_id, ver F2 / Racks).
 * Fuente única para Recepción (sugerencia en pantalla y asignación en el servidor).
 *
 * Por producto devuelve el slot "vigente" con este criterio determinístico:
 *   1) utilizable (no eliminado, activo, HABILITADA)  2) existente pero no utilizable  3) eliminado
 *   y, a igualdad, el primero en orden de recorrido (pasillo → módulo → nivel → posición).
 * estado: 'ASIGNADO' | 'INACTIVO' (bloqueado, en mantenimiento o desactivado) | 'ELIMINADO' (baja lógica)
 *
 * Multi-depósito: el depósito es el complejo (tenant); siempre se filtra por complex_id,
 * así que nunca se devuelve un slot de otro depósito aunque el SKU exista allí.
 * Una sola consulta para N productos (sin N+1); la ocupación se agrega solo sobre las ubicaciones slot.
 */
export async function findDedicatedSlots(db, complexId, productIds = null) {
  if (productIds && !productIds.length) return new Map();
  const [rows] = await db.query(
    `SELECT sl.product_id, sl.id, sl.codigo, sl.pasillo, sl.modulo, sl.nivel, sl.posicion, sl.descripcion,
            sl.capacidad, sl.estado_operativo, sl.activo, sl.deleted_at, sl.stock_minimo, sl.stock_maximo,
            COALESCE(oc.ocupado, 0) AS ocupado
       FROM storage_locations sl
       LEFT JOIN (SELECT bl.location_id, SUM(bl.cantidad) AS ocupado
                    FROM batch_locations bl
                    JOIN storage_locations s2 ON s2.id = bl.location_id AND s2.complex_id = ? AND s2.product_id IS NOT NULL
                   WHERE bl.deleted_at IS NULL GROUP BY bl.location_id) oc ON oc.location_id = sl.id
      WHERE sl.complex_id = ? AND sl.product_id IS NOT NULL ${productIds ? 'AND sl.product_id IN (?)' : ''}
      ORDER BY sl.product_id,
               (sl.deleted_at IS NULL AND sl.activo = 1 AND sl.estado_operativo = 'HABILITADA') DESC,
               (sl.deleted_at IS NULL) DESC,
               sl.pasillo, sl.modulo, sl.nivel, sl.posicion`,
    productIds ? [complexId, complexId, productIds] : [complexId, complexId],
  );
  const out = new Map();
  for (const r of rows) {
    const entry = out.get(r.product_id);
    if (entry) { entry.total += 1; continue; } // el primero (orden SQL) es el vigente
    const estado = r.deleted_at ? 'ELIMINADO' : (r.activo && r.estado_operativo === 'HABILITADA' ? 'ASIGNADO' : 'INACTIVO');
    out.set(r.product_id, {
      product_id: r.product_id,
      estado,
      total: 1,
      slot: {
        id: r.id, codigo: r.codigo, pasillo: r.pasillo, modulo: r.modulo, nivel: r.nivel, posicion: r.posicion,
        descripcion: r.descripcion, estado_operativo: r.estado_operativo, activo: Boolean(r.activo),
        capacidad: r.capacidad, ocupado: Number(r.ocupado),
        libre: r.capacidad === null ? null : Math.max(0, r.capacidad - Number(r.ocupado)),
        stock_minimo: r.stock_minimo, stock_maximo: r.stock_maximo,
      },
    });
  }
  return out;
}

/** Ubicaciones eliminadas que conservan producto ya advertidas en este proceso (evita llenar el log en cada consulta). */
const warned = new Set();
export function warnDeletedSlots(map, ctx, { always = false } = {}) {
  for (const e of map.values()) {
    if (e.estado !== 'ELIMINADO' || (!always && warned.has(e.slot.id))) continue;
    warned.add(e.slot.id);
    logEvent('warn', 'Slot dedicado eliminado: se mantiene el comportamiento actual (sin sugerencia)', {
      complex_id: ctx.complexId, user_id: ctx.userId, product_id: e.product_id, location_id: e.slot.id, codigo: e.slot.codigo,
    });
  }
}

/** Forma pública (lista) para el frontend. */
export const toList = (map) => [...map.values()];
