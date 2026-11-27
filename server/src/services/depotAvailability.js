import { AVAILABLE_STOCK_BY_COMPLEX_SQL } from './stock.js';
import { EFFECTIVE_PRICES_SQL } from './pricing.js';
import { HttpError } from '../utils/http.js';

/**
 * Depot availability for building orders (read-only).
 *
 * Definitions (all from existing data, no fixed values):
 *   existencia_deposito       physical units in depot locations (batch_locations.cantidad).
 *   reservado                 units reserved for customer orders (batch_locations.cantidad_reservada).
 *   disponible                AVAILABLE_STOCK rule (enabled locations, unreserved, not expired if the complex
 *                             blocks them): the same one the dispatch uses.
 *   comprometido              units requested/approved in transfers not yet dispatched (any PV):
 *                             PENDIENTE, APROBADO, EN_PREPARACION → COALESCE(aprobada, solicitada).
 *   disponible_transferencia  max(disponible − comprometido, 0).
 *   sugerido                  the same rule as the replenishment suggestions (SUGGESTED_SQL).
 *   precio                    current sale price for the PV channel (MINORISTA if it has none), same rule as the POS.
 *   indicador                 SIN_STOCK (disponible_transferencia = 0) · BAJO (does not cover the PV need: the
 *                             suggested quantity or, failing that, its stock_minimo) · DISPONIBLE.
 */

/** States where the transfer already counts as "in transit" to the PV (it is not suggested again). */
export const EN_CAMINO_STATES = ['PENDIENTE', 'APROBADO', 'EN_PREPARACION', 'DESPACHADO'];
/** States where the transfer commits depot stock not yet dispatched. */
export const COMPROMETIDO_STATES = ['PENDIENTE', 'APROBADO', 'EN_PREPARACION'];

/**
 * Suggested replenishment (single rule, also used by /replenishment/suggestions):
 * if levels are defined and stock + in-transit < minimum → optimum − stock − in-transit; otherwise 0.
 */
export const SUGGESTED_SQL = (ps, enCamino) =>
  `(CASE WHEN ${ps}.stock_minimo IS NOT NULL AND ${ps}.stock_optimo IS NOT NULL
          AND COALESCE(${ps}.stock_actual, 0) + ${enCamino} < ${ps}.stock_minimo
         THEN GREATEST(${ps}.stock_optimo - COALESCE(${ps}.stock_actual, 0) - ${enCamino}, 0) ELSE 0 END)`;

/** Visual indicator (same thresholds as the doc above). */
export function availabilityIndicator({ disponible_transferencia: disp, sugerido, stock_minimo: min }) {
  if (disp <= 0) return 'SIN_STOCK';
  const necesidad = Math.max(Number(sugerido) || 0, Number(min) || 0);
  return necesidad > 0 && disp < necesidad ? 'BAJO' : 'DISPONIBLE';
}

/**
 * @param db           connection or pool
 * @param complexId    depot (complex)
 * @param posId        PV the order is built for (its stock, levels and in-transit units)
 * @param onlyAssigned true → only products assigned to the PV
 * @param onlyInStock  true → only products with available stock in the depot (catalog for building orders)
 * @param productIds   optional: limit to these products
 */
export async function depotAvailability(db, { complexId, posId, onlyAssigned, onlyInStock = false, productIds = null }) {
  const enCamino = 'COALESCE(ec.en_camino, 0)';
  const [[ch]] = await db.query(
    `SELECT COALESCE(pos.sales_channel_id, (SELECT id FROM sales_channels WHERE complex_id = ? AND codigo = 'MINORISTA')) AS id
       FROM points_of_sale pos WHERE pos.id = ?`, [complexId, posId]);
  const filterIds = productIds?.length ? 'AND p.id IN (?)' : '';
  const [rows] = await db.query(
    `SELECT p.id AS product_id, p.sku, p.nombre_producto, p.unidad_medida,
            COALESCE(ps.asignado, 0) AS asignado,
            COALESCE(ps.stock_actual, 0) AS stock_pv, ps.stock_minimo, ps.stock_optimo,
            ${enCamino} AS en_camino,
            COALESCE(fis.existencia, 0) AS existencia_deposito,
            COALESCE(fis.reservado, 0) AS reservado,
            COALESCE(dep.disponible, 0) AS disponible,
            COALESCE(com.comprometido, 0) AS comprometido,
            GREATEST(COALESCE(dep.disponible, 0) - COALESCE(com.comprometido, 0), 0) AS disponible_transferencia,
            ${SUGGESTED_SQL('ps', enCamino)} AS sugerido,
            ing.ultimo_ingreso, rep.ultima_reposicion, rep.ultima_reposicion_cantidad, pr.precio
       FROM products p
       ${onlyAssigned ? 'JOIN' : 'LEFT JOIN'} pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ?${onlyAssigned ? ' AND ps.asignado = 1' : ''}
       LEFT JOIN (SELECT b.product_id, SUM(bl.cantidad) AS existencia, SUM(bl.cantidad_reservada) AS reservado
                    FROM batch_locations bl
                    JOIN inventory_batches b ON b.id = bl.batch_id
                    JOIN storage_locations sl ON sl.id = bl.location_id
                   WHERE sl.complex_id = ? AND bl.deleted_at IS NULL AND sl.deleted_at IS NULL
                   GROUP BY b.product_id) fis ON fis.product_id = p.id
       LEFT JOIN (${AVAILABLE_STOCK_BY_COMPLEX_SQL}) dep ON dep.product_id = p.id
       LEFT JOIN (SELECT ti.product_id, SUM(COALESCE(ti.cantidad_aprobada, ti.cantidad_solicitada)) AS comprometido
                    FROM transfers t JOIN transfer_items ti ON ti.transfer_id = t.id
                   WHERE t.complex_id = ? AND t.estado IN (?)
                   GROUP BY ti.product_id) com ON com.product_id = p.id
       LEFT JOIN (SELECT ti.product_id, SUM(COALESCE(ti.cantidad_despachada, ti.cantidad_aprobada, ti.cantidad_solicitada)) AS en_camino
                    FROM transfers t JOIN transfer_items ti ON ti.transfer_id = t.id
                   WHERE t.point_of_sale_id = ? AND t.estado IN (?)
                   GROUP BY ti.product_id) ec ON ec.product_id = p.id
       LEFT JOIN (SELECT m.product_id, MAX(m.created_at) AS ultimo_ingreso
                    FROM stock_movements m
                   WHERE m.complex_id = ? AND m.point_of_sale_id IS NULL AND m.cantidad > 0 AND m.tipo IN ('INGRESO', 'DEVOLUCION', 'REINGRESO')
                   GROUP BY m.product_id) ing ON ing.product_id = p.id
       LEFT JOIN (SELECT x.product_id, x.fecha AS ultima_reposicion, x.cantidad AS ultima_reposicion_cantidad
                    FROM (SELECT ti.product_id, t.fecha_recepcion AS fecha, ti.cantidad_recibida AS cantidad,
                                 ROW_NUMBER() OVER (PARTITION BY ti.product_id ORDER BY t.fecha_recepcion DESC, t.id DESC) AS rn
                            FROM transfers t JOIN transfer_items ti ON ti.transfer_id = t.id
                           WHERE t.point_of_sale_id = ? AND t.fecha_recepcion IS NOT NULL AND ti.cantidad_recibida > 0) x
                   WHERE x.rn = 1) rep ON rep.product_id = p.id
       LEFT JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
      WHERE p.complex_id = ? AND p.activo = 1 ${onlyInStock ? 'AND COALESCE(dep.disponible, 0) > 0' : ''} ${filterIds}
      ORDER BY p.nombre_producto`,
    [posId, complexId, complexId, complexId, COMPROMETIDO_STATES, posId, EN_CAMINO_STATES, complexId, posId, ch?.id ?? null, complexId, complexId,
      ...(filterIds ? [productIds] : [])],
  );
  return rows.map((r) => ({ ...r, indicador: availabilityIndicator(r) }));
}

/**
 * Backend validation when sending a request to the depot: no line may exceed the depot's real available stock
 * (`disponible`: unreserved, in enabled locations). What other pending orders committed is NOT subtracted: a
 * pending order that may never be approved must not block the other PVs; the actual coverage is checked again
 * when preparing/dispatching. Throws 409 listing the products that do not fit.
 * Drafts (BORRADOR) do not commit stock, so they are validated when they are sent.
 */
export async function assertDepotCovers(db, { complexId, posId, items }) {
  if (!items.length) return;
  const rows = await depotAvailability(db, { complexId, posId, onlyAssigned: false, productIds: items.map((i) => i.product_id) });
  const byId = new Map(rows.map((r) => [r.product_id, r]));
  const faltan = items.filter((i) => i.cantidad > (byId.get(i.product_id)?.disponible ?? 0));
  if (faltan.length) {
    throw new HttpError(409, `Stock insuficiente en el depósito: ${faltan.map((i) => {
      const r = byId.get(i.product_id);
      return `${r?.nombre_producto || `#${i.product_id}`} (disponible ${r?.disponible ?? 0}, pedido ${i.cantidad})`;
    }).join('; ')}`, { productIds: faltan.map((i) => i.product_id) });
  }
}
