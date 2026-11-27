import { pool, query, withTransaction } from '../config/db.js';
import { invalidate } from '../services/cache.js';
import { HttpError, requireFields } from '../utils/http.js';
import { assertOwned } from '../utils/tenant.js';

export async function list(req, res) {
  res.json(await query(
    `SELECT pl.*,
            (CURDATE() >= pl.fecha_vigencia_inicio AND (pl.fecha_vigencia_fin IS NULL OR CURDATE() <= pl.fecha_vigencia_fin)) AS vigente,
            (SELECT COUNT(*) FROM product_prices pp WHERE pp.price_list_id = pl.id) AS productos,
            (SELECT JSON_ARRAYAGG(cpl.canal_id) FROM channel_price_lists cpl WHERE cpl.price_list_id = pl.id) AS canales
       FROM price_lists pl WHERE pl.complex_id = ? ORDER BY pl.es_base DESC, pl.nombre`,
    [req.complexId],
  ));
}

export async function create(req, res) {
  requireFields(req.body, ['nombre', 'fecha_vigencia_inicio']);
  const b = req.body;
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      'INSERT INTO price_lists (complex_id, nombre, es_base, fecha_vigencia_inicio, fecha_vigencia_fin) VALUES (?,?,?,?,?)',
      [req.complexId, b.nombre, Number(Boolean(b.es_base)), b.fecha_vigencia_inicio, b.fecha_vigencia_fin || null],
    );
    await setChannels(conn, r.insertId, b.canales || [], req.complexId);
    return r.insertId;
  });
  invalidate(`complex:${req.complexId}:`);
  res.status(201).json({ id });
}

export async function update(req, res) {
  requireFields(req.body, ['nombre', 'fecha_vigencia_inicio']);
  const b = req.body;
  await withTransaction(async (conn) => {
    await assertOwned(conn, 'price_lists', req.params.id, req.complexId, 'Lista');
    await conn.query(
      'UPDATE price_lists SET nombre = ?, es_base = ?, fecha_vigencia_inicio = ?, fecha_vigencia_fin = ? WHERE id = ?',
      [b.nombre, Number(Boolean(b.es_base)), b.fecha_vigencia_inicio, b.fecha_vigencia_fin || null, req.params.id],
    );
    if (Array.isArray(b.canales)) await setChannels(conn, req.params.id, b.canales, req.complexId);
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

async function setChannels(conn, priceListId, canales, complexId) {
  await conn.query('DELETE FROM channel_price_lists WHERE price_list_id = ?', [priceListId]);
  for (const canal of canales) {
    await assertOwned(conn, 'sales_channels', canal, complexId, 'Canal');
    await conn.query('INSERT INTO channel_price_lists (canal_id, price_list_id) VALUES (?,?)', [canal, priceListId]);
  }
}

/** Matriz producto/precio de una lista (incluye productos sin precio cargado). */
export async function prices(req, res) {
  await assertOwned(pool, 'price_lists', req.params.id, req.complexId, 'Lista');
  res.json(await query(
    `SELECT p.id AS product_id, p.sku, p.nombre_producto, p.costo_base, pp.precio, pp.margen_aplicado
       FROM products p
       LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.price_list_id = ?
      WHERE p.complex_id = ? AND p.activo = 1 ORDER BY p.nombre_producto`,
    [req.params.id, req.complexId],
  ));
}

/**
 * Upsert masivo de precios.
 * body: { items: [{ product_id, precio?, margen? }] }  — si viene margen sin precio, precio = costo_base * (1 + margen/100)
 * o body: { margen_global } para recalcular todos los productos desde costo_base.
 */
export async function upsertPrices(req, res) {
  const listId = req.params.id;
  let count = 0;
  await withTransaction(async (conn) => {
    await assertOwned(conn, 'price_lists', listId, req.complexId, 'Lista');
    let items = req.body.items;
    if (req.body.margen_global !== undefined) {
      const [prods] = await conn.query('SELECT id AS product_id FROM products WHERE complex_id = ? AND activo = 1', [req.complexId]);
      items = prods.map((p) => ({ product_id: p.product_id, margen: Number(req.body.margen_global) }));
    }
    if (!Array.isArray(items)) throw new HttpError(400, 'items requerido');
    if (!items.length) return;
    // Costos de todos los productos en una sola consulta (antes: una por ítem)
    const [costs] = await conn.query('SELECT id, costo_base FROM products WHERE id IN (?) AND complex_id = ?',
      [items.map((i) => Number(i.product_id)), req.complexId]);
    const costById = new Map(costs.map((c) => [c.id, c]));
    for (const it of items) {
      const prod = costById.get(Number(it.product_id));
      if (!prod) throw new HttpError(404, `Producto ${it.product_id} no encontrado`);
      let precio = it.precio;
      let margen = it.margen ?? null;
      if ((precio === undefined || precio === null || precio === '') && margen !== null) {
        // Sin costo cargado (p. ej. artículos importados por CSV) el margen daría precio 0: se conserva el precio vigente
        if (!(Number(prod.costo_base) > 0)) continue;
        precio = Math.round(prod.costo_base * (1 + Number(margen) / 100) * 100) / 100;
      } else if (precio !== undefined && precio !== null && precio !== '' && prod.costo_base > 0) {
        margen = Math.round(((Number(precio) / prod.costo_base) - 1) * 10000) / 100;
      }
      if (precio === undefined || precio === null || precio === '') continue;
      await conn.query(
        `INSERT INTO product_prices (price_list_id, product_id, precio, margen_aplicado) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE precio = VALUES(precio), margen_aplicado = VALUES(margen_aplicado)`,
        [listId, it.product_id, precio, margen],
      );
      count++;
    }
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true, actualizados: count });
}
