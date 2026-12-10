import { cleanText, normKey } from '../utils/text.js';
import { createBaseList, inChunks, parsePrice, resolvePriceTarget } from './productImport.js';

/**
 * "Importar artículos" → mode "Actualizar precios": updates ONLY the sale price of EXISTING products.
 * Never creates products, categories, providers or relations, and never touches any other field.
 *
 * A row updates a price only when the four keys match the same product exactly — categoria, proveedor, codigo and
 * articulo — compared with normKey (trimmed, case-insensitive, accents and repeated spaces ignored):
 *   codigo    = products.sku
 *   articulo  = products.nombre_producto
 *   categoria = the product's category name
 *   proveedor = ANY of the product's providers (product_providers; a product may have several)
 * The price goes to the same list as the article import: the one the chosen channel uses today (resolvePriceTarget).
 *
 * Result per row (estado):
 *   ACTUALIZADO   full match and a different price          (preview: "se actualizará")
 *   SIN_CAMBIOS   full match and the same price
 *   NO_ENCONTRADO the code does not exist, or one of the other three keys differs (the observation says which)
 *   INCOMPLETO    one of the four keys is empty
 *   ERROR         invalid or empty price, or the same product matched again with a DIFFERENT price (first row wins;
 *                 the same price again counts as SIN_CAMBIOS)
 *
 * Performance: 5 queries per complex (products, categories, product providers, current prices), all with existing
 * indexes; matching in memory with Maps (no query per row); writes in batches of 500 (INSERT … ON DUPLICATE KEY).
 */

export const ESTADOS = ['ACTUALIZADO', 'SIN_CAMBIOS', 'NO_ENCONTRADO', 'INCOMPLETO', 'ERROR'];

/** Current state of the complex needed to match rows (few queries, no N+1). */
export async function loadPriceContext(db, complexId, posId) {
  const target = await resolvePriceTarget(db, complexId, posId);
  const [[products], [categories], [providers], [prices]] = await Promise.all([
    db.query('SELECT id, sku, nombre_producto, category_id FROM products WHERE complex_id = ?', [complexId]),
    db.query('SELECT id, nombre FROM categories WHERE complex_id = ?', [complexId]),
    db.query(
      `SELECT pp.product_id, pv.razon_social FROM product_providers pp
         JOIN products p ON p.id = pp.product_id JOIN providers pv ON pv.id = pp.provider_id
        WHERE p.complex_id = ? AND pv.deleted_at IS NULL`, [complexId]),
    target.list ? db.query('SELECT product_id, precio FROM product_prices WHERE price_list_id = ?', [target.list.id]) : [[]],
  ]);
  const categoryName = new Map(categories.map((c) => [c.id, c.nombre]));
  const providersOf = new Map();
  for (const r of providers) {
    if (!providersOf.has(r.product_id)) providersOf.set(r.product_id, new Map());
    providersOf.get(r.product_id).set(normKey(r.razon_social), r.razon_social);
  }
  return {
    complexId,
    target,
    productBySku: new Map(products.map((p) => [normKey(p.sku), p])),
    categoryName,
    providersOf,
    priceByProduct: new Map(prices.map((p) => [p.product_id, Number(p.precio)])),
  };
}

/** Builds the plan (no writes). Each row: { fila, estado, categoria, proveedor, codigo, articulo, precio_anterior, precio_nuevo, observacion }. */
export function buildPricePlan(rows, ctx) {
  const filas = [];
  const updates = [];
  const firstRowOf = new Map(); // product id → { fila, precio } of its first full match
  for (const r of rows) {
    const f = {
      fila: r.fila, estado: null,
      categoria: cleanText(r.categoria), proveedor: cleanText(r.proveedor), codigo: cleanText(r.codigo), articulo: cleanText(r.articulo),
      precio_anterior: null, precio_nuevo: null, observacion: '',
    };
    filas.push(f);
    const faltan = [['categoria', 'categoría'], ['proveedor', 'proveedor'], ['codigo', 'código'], ['articulo', 'artículo']].filter(([k]) => !f[k]).map(([, l]) => l);
    if (faltan.length) { f.estado = 'INCOMPLETO'; f.observacion = `Falta: ${faltan.join(', ')}`; continue; }
    const price = parsePrice(r.precio);
    if (!price.empty && !price.error) f.precio_nuevo = price.value;
    const key = normKey(f.codigo);
    const p = ctx.productBySku.get(key);
    if (!p) { f.estado = 'NO_ENCONTRADO'; f.observacion = 'El código no existe'; continue; }
    f.precio_anterior = ctx.priceByProduct.get(p.id) ?? null;
    const diffs = [];
    if (normKey(p.nombre_producto) !== normKey(f.articulo)) diffs.push(`artículo (en sistema: "${p.nombre_producto}")`);
    const cat = p.category_id ? ctx.categoryName.get(p.category_id) : null;
    if (normKey(cat || '') !== normKey(f.categoria)) diffs.push(`categoría (en sistema: ${cat ? `"${cat}"` : 'sin categoría'})`);
    const provs = ctx.providersOf.get(p.id);
    if (!provs?.has(normKey(f.proveedor))) diffs.push(`proveedor (en sistema: ${provs?.size ? [...provs.values()].map((v) => `"${v}"`).join(', ') : 'sin proveedor'})`);
    if (diffs.length) { f.estado = 'NO_ENCONTRADO'; f.observacion = `Coincidencia inválida: no coincide ${diffs.join('; ')}`; continue; }

    if (price.empty || price.error) { f.estado = 'ERROR'; f.observacion = price.error || 'Precio vacío'; continue; }
    // Same product matched again (e.g. one row per provider): the first row counts; a different price is a conflict
    const first = firstRowOf.get(p.id);
    if (first) {
      if (first.precio === price.value) { f.estado = 'SIN_CAMBIOS'; f.observacion = `Repetido: ya considerado en la fila ${first.fila}`; } else {
        f.estado = 'ERROR'; f.observacion = `Precio distinto al de la fila ${first.fila} para el mismo artículo (vale la fila ${first.fila})`;
      }
      continue;
    }
    firstRowOf.set(p.id, { fila: f.fila, precio: price.value });
    if (f.precio_anterior === price.value) { f.estado = 'SIN_CAMBIOS'; f.observacion = 'El precio ya es el mismo'; continue; }
    f.estado = 'ACTUALIZADO';
    f.observacion = f.precio_anterior === null ? 'Sin precio previo en la lista' : '';
    updates.push({ productId: p.id, precio: price.value });
  }
  const count = (e) => filas.filter((x) => x.estado === e).length;
  const actualizar = count('ACTUALIZADO');
  const sinCambios = count('SIN_CAMBIOS');
  return {
    filas,
    updates,
    resumen: {
      total: filas.length,
      coincidencias: actualizar + sinCambios,
      actualizar,
      sin_cambios: sinCambios,
      no_encontrados: count('NO_ENCONTRADO'),
      incompletos: count('INCOMPLETO'),
      errores: count('ERROR'),
    },
  };
}

/** Writes the prices (transaction opened by the caller). Only product_prices.precio (and margen_aplicado reset, as the article import). */
export async function applyPricePlan(conn, plan, ctx) {
  let list = ctx.target.list;
  if (plan.updates.length && !list) list = await createBaseList(conn, ctx.complexId);
  await inChunks(plan.updates, (chunk) => conn.query(
    `INSERT INTO product_prices (price_list_id, product_id, precio, margen_aplicado) VALUES ?
     ON DUPLICATE KEY UPDATE precio = VALUES(precio), margen_aplicado = NULL`,
    [chunk.map((u) => [list.id, u.productId, u.precio, null])],
  ));
  return { list, precios: plan.updates.length };
}
