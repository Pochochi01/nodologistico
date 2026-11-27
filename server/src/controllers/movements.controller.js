import { query } from '../config/db.js';
import { assignedFilter } from '../services/productScope.js';

/**
 * Libro de movimientos de stock con trazabilidad (lote, remito, pedido, transferencia, usuario).
 * Filtros: ?tipo= &product_id= &point_of_sale_id= (o 'deposito') &transfer_id= &desde= &hasta= &limit=
 * PUNTO_VENTA solo ve los movimientos de su ubicación.
 */
export async function list(req, res) {
  const where = ['m.complex_id = ?'];
  const params = [req.complexId];
  const q = req.query;
  if (req.user.rol === 'PUNTO_VENTA') {
    where.push('m.point_of_sale_id = ?', assignedFilter('p'));
    params.push(req.user.point_of_sale_id, req.user.point_of_sale_id);
  }
  else if (q.point_of_sale_id === 'deposito') where.push('m.point_of_sale_id IS NULL');
  else if (q.point_of_sale_id) { where.push('m.point_of_sale_id = ?'); params.push(Number(q.point_of_sale_id)); }
  if (q.tipo) { where.push('m.tipo = ?'); params.push(q.tipo); }
  if (q.product_id) { where.push('m.product_id = ?'); params.push(Number(q.product_id)); }
  if (q.location_id) { where.push('m.location_id = ?'); params.push(Number(q.location_id)); }
  if (q.transfer_id) { where.push('m.transfer_id = ?'); params.push(Number(q.transfer_id)); }
  if (q.desde) { where.push('m.created_at >= ?'); params.push(q.desde); }
  if (q.hasta) { where.push('m.created_at < ? + INTERVAL 1 DAY'); params.push(q.hasta); }
  const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || 200, 1), 1000); // entero acotado: se interpola en LIMIT
  res.json(await query(
    `SELECT m.id, m.tipo, m.cantidad, m.created_at, m.observacion,
            p.sku, p.nombre_producto, b.numero_lote, sl.codigo AS ubicacion_rack,
            COALESCE(pos.nombre, 'Depósito') AS ubicacion, m.point_of_sale_id,
            r.remito, m.order_id, t.numero AS transferencia, m.transfer_id, u.nombre AS usuario
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN inventory_batches b ON b.id = m.batch_id
       LEFT JOIN storage_locations sl ON sl.id = m.location_id
       LEFT JOIN points_of_sale pos ON pos.id = m.point_of_sale_id
       LEFT JOIN receptions r ON r.id = m.reception_id
       LEFT JOIN transfers t ON t.id = m.transfer_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.id DESC LIMIT ${limit}`,
    params,
  ));
}
