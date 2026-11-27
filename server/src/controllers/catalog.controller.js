import { query } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { AVAILABLE_STOCK_BY_COMPLEX_SQL } from '../services/stock.js';
import { EFFECTIVE_PRICES_SQL } from '../services/pricing.js';
import { imageUrls } from '../services/media.js';

/**
 * Catálogo para el CLIENTE: precio vigente según su canal y disponibilidad (stock no vencido).
 * Para ADMIN/SUPER_ADMIN se puede pasar ?channel_id= para previsualizar precios de un canal.
 * Precios, disponible y descuentos se calculan con tablas derivadas (una pasada c/u), sin subconsultas por producto.
 */
export async function catalog(req, res) {
  let channelId = Number(req.query.channel_id);
  if (req.user.rol === 'CLIENTE') {
    const [acc] = await query('SELECT sales_channel_id FROM client_accounts WHERE user_id = ?', [req.user.id]);
    if (!acc) throw new HttpError(403, 'Cuenta de cliente incompleta');
    channelId = acc.sales_channel_id;
  }
  if (!channelId) throw new HttpError(400, 'channel_id requerido');

  const rows = await query(
    `SELECT p.id, p.sku, p.nombre_producto, p.unidad_medida, p.descripcion, p.destacado, cat.nombre AS categoria, img.archivo AS imagen,
            pr.precio, COALESCE(dep.disponible, 0) AS disponible, vd.descuentos
       FROM products p
       JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
       LEFT JOIN (${AVAILABLE_STOCK_BY_COMPLEX_SQL}) dep ON dep.product_id = p.id
       LEFT JOIN (SELECT product_id, JSON_ARRAYAGG(JSON_OBJECT('cantidad_minima', cantidad_minima, 'tipo', tipo_descuento, 'valor', valor_descuento)) AS descuentos
                    FROM volume_discounts WHERE sales_channel_id = ? GROUP BY product_id) vd ON vd.product_id = p.id
       LEFT JOIN categories cat ON cat.id = p.category_id AND cat.deleted_at IS NULL
       LEFT JOIN product_images img ON img.product_id = p.id AND img.principal_key IS NOT NULL
      WHERE p.complex_id = ? AND p.activo = 1
      ORDER BY p.destacado DESC, p.nombre_producto`,
    [channelId, req.complexId, req.complexId, channelId, req.complexId],
  );
  res.json(rows.map(({ imagen, ...r }) => ({ ...r, imagen: imageUrls(req.complexId, imagen) })));
}
