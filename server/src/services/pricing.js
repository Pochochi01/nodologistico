import { HttpError } from '../utils/http.js';

/**
 * Precio vigente por producto para un canal, para todo el complejo en UNA consulta (window function).
 * Misma regla que resolveUnitPrice: lista vigente asignada al canal (la de inicio más reciente) y, si no hay, la lista base.
 * Parámetros, en orden: [channelId, complexId].  Uso: LEFT JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
 */
export const EFFECTIVE_PRICES_SQL = `
  SELECT ranked.product_id, ranked.precio FROM (
    SELECT pp.product_id, pp.precio,
           ROW_NUMBER() OVER (PARTITION BY pp.product_id ORDER BY (cpl.canal_id IS NOT NULL) DESC, pl.fecha_vigencia_inicio DESC, pl.id DESC) AS rn
      FROM product_prices pp
      JOIN price_lists pl ON pl.id = pp.price_list_id
      LEFT JOIN channel_price_lists cpl ON cpl.price_list_id = pl.id AND cpl.canal_id = ?
     WHERE pl.complex_id = ?
       AND CURDATE() >= pl.fecha_vigencia_inicio
       AND (pl.fecha_vigencia_fin IS NULL OR CURDATE() <= pl.fecha_vigencia_fin)
       AND (cpl.canal_id IS NOT NULL OR pl.es_base = 1)
  ) ranked WHERE ranked.rn = 1`;

/**
 * Precio vigente de un producto para un canal.
 * Prioriza listas específicas (es_base=0) vigentes asignadas al canal; si no hay, usa la lista base vigente del complejo.
 */
export async function resolveUnitPrice(conn, { complexId, channelId, productId, cantidad }) {
  const [rows] = await conn.query(
    `SELECT pp.precio, pl.es_base
       FROM product_prices pp
       JOIN price_lists pl ON pl.id = pp.price_list_id
       LEFT JOIN channel_price_lists cpl ON cpl.price_list_id = pl.id AND cpl.canal_id = ?
      WHERE pl.complex_id = ? AND pp.product_id = ?
        AND CURDATE() >= pl.fecha_vigencia_inicio
        AND (pl.fecha_vigencia_fin IS NULL OR CURDATE() <= pl.fecha_vigencia_fin)
        AND (cpl.canal_id IS NOT NULL OR pl.es_base = 1)
      ORDER BY (cpl.canal_id IS NOT NULL) DESC, pl.fecha_vigencia_inicio DESC, pl.id DESC
      LIMIT 1`,
    [channelId, complexId, productId],
  );
  if (!rows.length) throw new HttpError(422, `Producto ${productId} sin precio vigente para el canal`);
  const lista = Number(rows[0].precio);

  const [discounts] = await conn.query(
    `SELECT tipo_descuento, valor_descuento FROM volume_discounts
      WHERE sales_channel_id = ? AND product_id = ? AND cantidad_minima <= ?
      ORDER BY cantidad_minima DESC LIMIT 1`,
    [channelId, productId, cantidad],
  );
  let unit = lista;
  if (discounts.length) {
    const d = discounts[0];
    unit = d.tipo_descuento === 'PORCENTAJE' ? lista * (1 - d.valor_descuento / 100) : lista - d.valor_descuento;
  }
  return { precioLista: lista, precioUnitario: Math.max(0, Math.round(unit * 100) / 100) };
}
