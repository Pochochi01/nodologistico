import { pool, query } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { assertOwned } from '../utils/tenant.js';

export const DEFAULT_CHANNELS = [
  ['MINORISTA', 'Minorista'],
  ['DRUGSTORE', 'Drugstore / Kiosco'],
  ['SUPERMERCADO', 'Supermercados'],
  ['MAYORISTA', 'Mayorista'],
  ['HORECA', 'HORECA (Hoteles, Restaurantes, Cafeterías)'],
];

export async function list(req, res) {
  res.json(await query(
    `SELECT sc.*,
            (SELECT GROUP_CONCAT(pl.nombre ORDER BY pl.nombre SEPARATOR ', ')
               FROM channel_price_lists cpl JOIN price_lists pl ON pl.id = cpl.price_list_id
              WHERE cpl.canal_id = sc.id) AS listas,
            (SELECT COUNT(*) FROM client_accounts ca WHERE ca.sales_channel_id = sc.id) AS clientes
       FROM sales_channels sc WHERE sc.complex_id = ? ORDER BY sc.id`,
    [req.complexId],
  ));
}

export async function rename(req, res) {
  requireFields(req.body, ['nombre']);
  const r = await query('UPDATE sales_channels SET nombre = ? WHERE id = ? AND complex_id = ?', [req.body.nombre, req.params.id, req.complexId]);
  if (!r.affectedRows) throw new HttpError(404, 'Canal no encontrado');
  res.json({ ok: true });
}

export async function listDiscounts(req, res) {
  res.json(await query(
    `SELECT vd.*, p.sku, p.nombre_producto, sc.nombre AS canal_nombre
       FROM volume_discounts vd
       JOIN sales_channels sc ON sc.id = vd.sales_channel_id
       JOIN products p ON p.id = vd.product_id
      WHERE sc.complex_id = ? ORDER BY sc.id, p.nombre_producto, vd.cantidad_minima`,
    [req.complexId],
  ));
}

export async function createDiscount(req, res) {
  requireFields(req.body, ['sales_channel_id', 'product_id', 'cantidad_minima', 'tipo_descuento', 'valor_descuento']);
  const b = req.body;
  if (!['PORCENTAJE', 'MONTO_FIJO'].includes(b.tipo_descuento)) throw new HttpError(400, 'Tipo de descuento inválido');
  if (b.tipo_descuento === 'PORCENTAJE' && Number(b.valor_descuento) > 100) throw new HttpError(400, 'El porcentaje no puede superar 100');
  await assertOwned(pool, 'sales_channels', b.sales_channel_id, req.complexId, 'Canal');
  await assertOwned(pool, 'products', b.product_id, req.complexId, 'Producto');
  const r = await query(
    'INSERT INTO volume_discounts (sales_channel_id, product_id, cantidad_minima, tipo_descuento, valor_descuento) VALUES (?,?,?,?,?)',
    [b.sales_channel_id, b.product_id, b.cantidad_minima, b.tipo_descuento, b.valor_descuento],
  );
  res.status(201).json({ id: r.insertId });
}

export async function removeDiscount(req, res) {
  const r = await query(
    `DELETE vd FROM volume_discounts vd JOIN sales_channels sc ON sc.id = vd.sales_channel_id
      WHERE vd.id = ? AND sc.complex_id = ?`,
    [req.params.id, req.complexId],
  );
  if (!r.affectedRows) throw new HttpError(404, 'Descuento no encontrado');
  res.json({ ok: true });
}
