import crypto from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { HttpError } from '../utils/http.js';
import { cleanText, normKey, slugify } from '../utils/text.js';
import { isXlsx, parseXlsx } from './xlsx.js';

/**
 * Importación masiva de artículos desde CSV (Código, Artículo, Categoría, Proveedor, Precio).
 *
 * Flujo: el archivo se analiza con `buildPlan` SIN escribir (vista previa). Al confirmar se vuelve a enviar el
 * mismo archivo y `applyPlan` recalcula el plan dentro de la transacción (los datos pudieron cambiar entre medio)
 * y lo aplica por lotes: no hay estado en memoria entre preview y confirmación.
 *
 * Reglas: SKU = clave (crea o actualiza); categorías y proveedores se reutilizan ignorando mayúsculas, acentos y
 * espacios, o se crean; el precio es de VENTA (final, IVA incl.) y va a la lista que el canal del punto de venta
 * usa hoy; nunca toca costo, stock, lotes, movimientos ni recepciones.
 */

export const IMPORT_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 20000 };
const CHUNK = 500;
const SKU_RE = /^[A-Z0-9][A-Z0-9 ._/-]{0,39}$/;
const NO_CODE = new Set(['', '-', 'S/C', 'SC', 'SIN COD', 'SIN COD.', 'SIN CODIGO', 'N/A', 'NA']);
const COLUMNS = { CODIGO: 'codigo', ARTICULO: 'articulo', CATEGORIA: 'categoria', PROVEEDOR: 'proveedor', PRECIO: 'precio' };

/** UTF-8 (con o sin BOM); si no es UTF-8 válido se asume Windows-1252 (CSV guardado por Excel en español). */
export function decodeCsv(buffer) {
  if (buffer.includes(0)) throw new HttpError(400, 'El archivo no es un CSV de texto');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { text = new TextDecoder('windows-1252').decode(buffer); }
  return text.replace(/^﻿/, '');
}

/** Separador detectado en el encabezado: coma (formato pedido), punto y coma (Excel en español) o tabulación. */
function detectDelimiter(text) {
  const head = text.slice(0, text.search(/\r?\n|$/));
  return [';', ',', '\t'].map((d) => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
}

/** Lee el CSV y devuelve filas { fila, codigo, articulo, categoria, proveedor, precio } (fila = n° de línea en el archivo). */
export function parseCsv(buffer) {
  const text = decodeCsv(buffer);
  const delimiter = detectDelimiter(text);
  let records;
  try {
    records = parse(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, info: true });
  } catch (e) {
    throw new HttpError(400, `CSV ilegible: ${e.message}`);
  }
  return { rows: mapRecords(records.map(({ record, info }) => ({ line: info.lines, record }))), delimiter };
}

/**
 * Header → columns (Código, Artículo, Categoría, Proveedor, Precio; any order, accents/case ignored) and data rows
 * { fila, codigo, articulo, categoria, proveedor, precio }. Shared by CSV and Excel. Records: [{ line, record: [] }].
 */
export function mapRecords(records) {
  // Excel sheets may start with blank rows: the header is the first non-empty row
  const start = records.findIndex((r) => r.record.some((v) => cleanText(v)));
  if (start < 0) throw new HttpError(400, 'El archivo está vacío');
  const header = records[start].record.map((h) => COLUMNS[normKey(h)] || null);
  const missing = Object.values(COLUMNS).filter((c) => !header.includes(c));
  if (missing.length) throw new HttpError(400, `Faltan columnas en el encabezado: ${missing.join(', ')}. Esperadas: Código, Artículo, Categoría, Proveedor, Precio`);
  const rows = [];
  for (const { record, line } of records.slice(start + 1)) {
    if (record.every((v) => !cleanText(v))) continue;
    const row = { fila: line };
    header.forEach((col, i) => { if (col) row[col] = record[i] ?? ''; });
    rows.push(row);
  }
  if (!rows.length) throw new HttpError(400, 'El archivo no tiene filas de datos');
  if (rows.length > IMPORT_LIMITS.maxRows) throw new HttpError(413, `Máximo ${IMPORT_LIMITS.maxRows} filas por archivo (tiene ${rows.length})`);
  return rows;
}

/** CSV or Excel (.xlsx), detected by content (an .xlsx is a zip), not by the file name. */
export function parseFile(buffer) {
  if (isXlsx(buffer)) return { rows: mapRecords(parseXlsx(buffer)), formato: 'xlsx' };
  return { ...parseCsv(buffer), formato: 'csv' };
}

/**
 * Precio en formato argentino o internacional: "4200", "5584,383", "1.234,56", "$ 1.234", "1234.5".
 * Devuelve { value } (redondeado a 2 decimales), { empty } o { error }.
 */
export function parsePrice(raw) {
  let s = cleanText(raw).replace(/^\$\s*/, '').replace(/\s/g, '');
  if (!s) return { empty: true };
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: `Precio inválido "${cleanText(raw)}"` };
  const value = Math.round(Number(s) * 100) / 100;
  if (!(value > 0)) return { error: 'Precio inválido: debe ser mayor a 0' };
  if (value >= 1e10) return { error: 'Precio inválido: fuera de rango' };
  return { value };
}

/** SKU determinístico para filas sin código: el mismo artículo genera siempre el mismo SKU (reimportar actualiza). */
export const autoSku = (articulo) => `AUTO-${crypto.createHash('sha1').update(normKey(articulo)).digest('hex').slice(0, 12).toUpperCase()}`;

/**
 * Lista de precios destino: la que hoy resuelve el precio del canal (misma regla que services/pricing.js):
 * lista vigente asignada al canal y, si no hay, la lista base vigente. Canal = el del punto de venta o MINORISTA.
 */
export async function resolvePriceTarget(db, complexId, posId) {
  let pos = null;
  if (posId) {
    [[pos]] = await db.query('SELECT id, nombre, sales_channel_id FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, complexId]);
    if (!pos) throw new HttpError(404, 'Punto de venta no encontrado');
  }
  const [channels] = await db.query('SELECT id, codigo, nombre FROM sales_channels WHERE complex_id = ?', [complexId]);
  const channel = channels.find((c) => c.id === pos?.sales_channel_id) || channels.find((c) => c.codigo === 'MINORISTA') || null;
  const [[list]] = await db.query(
    `SELECT pl.id, pl.nombre, pl.es_base FROM price_lists pl
       LEFT JOIN channel_price_lists cpl ON cpl.price_list_id = pl.id AND cpl.canal_id = ?
      WHERE pl.complex_id = ? AND CURDATE() >= pl.fecha_vigencia_inicio
        AND (pl.fecha_vigencia_fin IS NULL OR CURDATE() <= pl.fecha_vigencia_fin)
        AND (cpl.canal_id IS NOT NULL OR pl.es_base = 1)
      ORDER BY (cpl.canal_id IS NOT NULL) DESC, pl.fecha_vigencia_inicio DESC, pl.id DESC LIMIT 1`,
    [channel?.id ?? null, complexId],
  );
  return { pos, channel, list: list || null };
}

/** Estado actual del complejo necesario para planificar (pocas consultas, sin N+1). */
export async function loadContext(db, complexId, posId) {
  const target = await resolvePriceTarget(db, complexId, posId);
  const [[products], [categories], [providers], [relations], [prices]] = await Promise.all([
    db.query('SELECT id, sku, nombre_producto, category_id FROM products WHERE complex_id = ?', [complexId]),
    db.query('SELECT id, nombre, slug FROM categories WHERE complex_id = ? AND deleted_at IS NULL', [complexId]),
    db.query('SELECT id, razon_social FROM providers WHERE complex_id = ? AND deleted_at IS NULL ORDER BY id', [complexId]),
    db.query('SELECT pp.product_id, pp.provider_id FROM product_providers pp JOIN products p ON p.id = pp.product_id WHERE p.complex_id = ?', [complexId]),
    target.list ? db.query('SELECT product_id, precio FROM product_prices WHERE price_list_id = ?', [target.list.id]) : [[]],
  ]);
  const providerByKey = new Map();
  for (const p of providers) if (!providerByKey.has(normKey(p.razon_social))) providerByKey.set(normKey(p.razon_social), p);
  return {
    complexId,
    target,
    productBySku: new Map(products.map((p) => [String(p.sku).toUpperCase(), p])),
    categoryBySlug: new Map(categories.map((c) => [c.slug, c])),
    providerByKey,
    relations: new Set(relations.map((r) => `${r.product_id}:${r.provider_id}`)),
    priceByProduct: new Map(prices.map((p) => [p.product_id, Number(p.precio)])),
  };
}

const ok = (msg) => ({ tipo: 'ok', msg });
const warn = (msg) => ({ tipo: 'warn', msg });
const fail = (msg) => ({ tipo: 'error', msg });

/** Valida y normaliza una fila. Devuelve { item } o { errors }. */
function validateRow(r) {
  const obs = [];
  const errors = [];
  const articulo = cleanText(r.articulo);
  const categoria = cleanText(r.categoria);
  const proveedor = cleanText(r.proveedor);
  if (!articulo) errors.push(fail('Fila incompleta: falta el artículo'));
  else if (articulo.length > 160) errors.push(fail('Artículo demasiado largo (máx. 160)'));
  let sku = cleanText(r.codigo).toUpperCase();
  if (NO_CODE.has(sku)) sku = '';
  if (!sku && articulo) { sku = autoSku(articulo); obs.push(warn(`Sin código: se usa el SKU generado ${sku}`)); }
  else if (sku && !SKU_RE.test(sku)) errors.push(fail(`SKU inválido "${cleanText(r.codigo)}" (letras, números, espacio . _ / -; máx. 40)`));
  const price = parsePrice(r.precio);
  if (price.error) errors.push(fail(price.error));
  if (categoria.length > 80) errors.push(fail('Categoría demasiado larga (máx. 80)'));
  else if (categoria && !slugify(categoria)) errors.push(fail(`Categoría inválida "${categoria}"`));
  if (proveedor.length > 160) errors.push(fail('Proveedor demasiado largo (máx. 160)'));
  if (errors.length) return { sku, articulo, errors };
  if (price.empty) obs.push(warn('Sin precio: no se modifica el precio'));
  if (!categoria) obs.push(warn('Sin categoría'));
  if (!proveedor) obs.push(warn('Sin proveedor'));
  return { item: { fila: r.fila, sku, articulo, categoria, proveedor, precio: price.value ?? null }, obs };
}

/**
 * Plan de importación (no escribe). Resultado por fila: CREAR | ACTUALIZAR | SIN_CAMBIOS | COMBINADA | ERROR.
 * Filas repetidas con el mismo SKU y el mismo artículo se combinan (suman proveedores; vale el último precio);
 * mismo SKU con otro artículo es error (no se pisa un artículo con otro).
 */
export function buildPlan(rows, ctx) {
  const filas = [];
  const bySku = new Map(); // sku -> producto agregado
  for (const r of rows) {
    const v = validateRow(r);
    if (!v.item) { filas.push({ fila: r.fila, sku: v.sku, articulo: v.articulo, estado: 'ERROR', obs: v.errors }); continue; }
    const it = v.item;
    const prev = bySku.get(it.sku);
    if (prev && normKey(prev.articulo) !== normKey(it.articulo)) {
      filas.push({ fila: it.fila, sku: it.sku, articulo: it.articulo, estado: 'ERROR',
        obs: [fail(`SKU repetido: la fila ${prev.fila} usa el mismo código para "${prev.articulo}"`)] });
      continue;
    }
    const fila = { fila: it.fila, sku: it.sku, articulo: it.articulo, estado: null, obs: v.obs };
    filas.push(fila);
    if (prev) {
      fila.estado = 'COMBINADA';
      fila.obs.unshift(ok(`Mismo artículo que la fila ${prev.fila}: se combinan`));
      if (it.proveedor) prev.proveedores.set(normKey(it.proveedor), it.proveedor);
      if (it.precio !== null) {
        if (prev.precio !== null && prev.precio !== it.precio) fila.obs.push(warn(`Precio distinto al de la fila ${prev.fila}: se usa ${it.precio}`));
        prev.precio = it.precio;
      }
      if (it.categoria && !prev.categoria) prev.categoria = it.categoria;
      continue;
    }
    bySku.set(it.sku, { ...it, proveedores: new Map(it.proveedor ? [[normKey(it.proveedor), it.proveedor]] : []), filaRef: fila });
  }

  const newCategories = new Map(); // slug -> nombre
  const newProviders = new Map(); // key -> razon_social
  const products = [];
  let relaciones = 0;
  let precios = 0;
  for (const p of bySku.values()) {
    const fila = p.filaRef;
    const existing = ctx.productBySku.get(p.sku);
    const catSlug = p.categoria ? slugify(p.categoria) : null;
    const cat = catSlug ? ctx.categoryBySlug.get(catSlug) : null;
    if (catSlug && !cat && !newCategories.has(catSlug)) { newCategories.set(catSlug, p.categoria); fila.obs.push(ok(`Crear categoría "${p.categoria}"`)); }
    const provKeys = [...p.proveedores.keys()];
    for (const k of provKeys) {
      if (!ctx.providerByKey.has(k) && !newProviders.has(k)) { newProviders.set(k, p.proveedores.get(k)); fila.obs.push(ok(`Crear proveedor "${p.proveedores.get(k)}" (CUIT pendiente)`)); }
    }
    const newRel = provKeys.filter((k) => {
      const prov = ctx.providerByKey.get(k);
      return !existing || !prov || !ctx.relations.has(`${existing.id}:${prov.id}`);
    }).length;
    const currentPrice = existing ? ctx.priceByProduct.get(existing.id) : undefined;
    const priceChange = p.precio !== null && currentPrice !== p.precio;
    const nameChange = existing && existing.nombre_producto !== p.articulo;
    const catChange = existing && catSlug && (!cat || existing.category_id !== cat.id);
    relaciones += newRel;
    if (priceChange) precios++;

    if (!existing) {
      fila.estado = 'CREAR';
      fila.obs.unshift(ok('Crear producto'));
    } else if (nameChange || catChange || newRel || priceChange) {
      fila.estado = 'ACTUALIZAR';
      fila.obs.unshift(ok('Actualizar producto'));
      if (nameChange) fila.obs.push(ok(`Nombre: "${existing.nombre_producto}" → "${p.articulo}"`));
      if (catChange) fila.obs.push(ok(`Categoría → "${p.categoria}"`));
    } else {
      fila.estado = 'SIN_CAMBIOS';
      fila.obs.unshift(ok('Sin cambios'));
    }
    if (newRel) fila.obs.push(ok(`${newRel} relación(es) con proveedor nueva(s)`));
    if (priceChange) fila.obs.push(ok(currentPrice === undefined ? `Precio ${p.precio}` : `Precio ${currentPrice} → ${p.precio}`));
    products.push({ ...p, catSlug, provKeys, existing, write: !existing || nameChange || catChange, priceChange });
  }

  filas.sort((a, b) => a.fila - b.fila);
  const count = (e) => filas.filter((f) => f.estado === e).length;
  return {
    filas,
    products,
    newCategories,
    newProviders,
    resumen: {
      filas: filas.length,
      productos_crear: count('CREAR'),
      productos_actualizar: count('ACTUALIZAR'),
      sin_cambios: count('SIN_CAMBIOS'),
      combinadas: count('COMBINADA'),
      errores: count('ERROR'),
      advertencias: filas.filter((f) => f.obs.some((o) => o.tipo === 'warn')).length,
      categorias_crear: newCategories.size,
      proveedores_crear: newProviders.size,
      relaciones_crear: relaciones,
      precios_actualizar: precios,
    },
  };
}

/** Datos de la lista destino para mostrar en la vista previa. */
export function targetInfo(target) {
  return {
    punto_venta: target.pos ? { id: target.pos.id, nombre: target.pos.nombre } : null,
    canal: target.channel ? { id: target.channel.id, codigo: target.channel.codigo, nombre: target.channel.nombre } : null,
    lista: target.list ? { id: target.list.id, nombre: target.list.nombre, es_base: Boolean(target.list.es_base) } : null,
    lista_nueva: !target.list,
  };
}

export async function inChunks(arr, fn) {
  for (let i = 0; i < arr.length; i += CHUNK) await fn(arr.slice(i, i + CHUNK));
}

/** Nombre libre para la lista base creada por la importación (uq_pricelist_complex_nombre). */
export async function createBaseList(conn, complexId) {
  const [rows] = await conn.query('SELECT nombre FROM price_lists WHERE complex_id = ?', [complexId]);
  const used = new Set(rows.map((r) => normKey(r.nombre)));
  let nombre = 'Lista Base';
  for (let i = 2; used.has(normKey(nombre)); i++) nombre = `Lista Base ${i}`;
  const [r] = await conn.query('INSERT INTO price_lists (complex_id, nombre, es_base, fecha_vigencia_inicio) VALUES (?,?,1,CURDATE())', [complexId, nombre]);
  return { id: r.insertId, nombre, es_base: 1 };
}

/**
 * Aplica el plan dentro de `conn` (transacción abierta por el llamador). Escritura por lotes de 500:
 * categorías → proveedores → productos (upsert por SKU) → relaciones → precios.
 * No toca costo_base de productos existentes ni stock/lotes/movimientos/recepciones.
 */
export async function applyPlan(conn, plan, ctx) {
  const { complexId } = ctx;
  if (plan.newCategories.size) {
    await conn.query('INSERT INTO categories (complex_id, nombre, slug) VALUES ?', [[...plan.newCategories].map(([slug, nombre]) => [complexId, nombre, slug])]);
  }
  if (plan.newProviders.size) {
    await conn.query('INSERT INTO providers (complex_id, razon_social, cuit, pendiente_datos) VALUES ?', [[...plan.newProviders.values()].map((n) => [complexId, n, null, 1])]);
  }
  const [cats] = await conn.query('SELECT id, slug FROM categories WHERE complex_id = ? AND deleted_at IS NULL', [complexId]);
  const catId = new Map(cats.map((c) => [c.slug, c.id]));
  const [provs] = await conn.query('SELECT id, razon_social FROM providers WHERE complex_id = ? AND deleted_at IS NULL ORDER BY id', [complexId]);
  const provId = new Map();
  for (const p of provs) if (!provId.has(normKey(p.razon_social))) provId.set(normKey(p.razon_social), p.id);

  // Productos: alta con costo 0 / UN / IVA 21 (valores por defecto del modelo); en existentes solo nombre y categoría
  const toWrite = plan.products.filter((p) => p.write);
  await inChunks(toWrite, (chunk) => conn.query(
    `INSERT INTO products (complex_id, sku, nombre_producto, costo_base, unidad_medida, alicuota_iva, category_id) VALUES ?
     ON DUPLICATE KEY UPDATE nombre_producto = VALUES(nombre_producto), category_id = COALESCE(VALUES(category_id), category_id)`,
    [chunk.map((p) => [complexId, p.sku, p.articulo, 0, 'UN', 21, p.catSlug ? catId.get(p.catSlug) ?? null : null])],
  ));
  const productId = new Map([...ctx.productBySku].map(([sku, p]) => [sku, p.id]));
  const created = toWrite.filter((p) => !p.existing).map((p) => p.sku);
  await inChunks(created, async (chunk) => {
    const [rows] = await conn.query('SELECT id, sku FROM products WHERE complex_id = ? AND sku IN (?)', [complexId, chunk]);
    for (const r of rows) productId.set(String(r.sku).toUpperCase(), r.id);
  });

  const rels = plan.products.flatMap((p) => p.provKeys.map((k) => [productId.get(p.sku), provId.get(k)])).filter(([a, b]) => a && b);
  let relaciones = 0;
  await inChunks(rels, async (chunk) => {
    const [r] = await conn.query('INSERT IGNORE INTO product_providers (product_id, provider_id) VALUES ?', [chunk]);
    relaciones += r.affectedRows;
  });

  const priced = plan.products.filter((p) => p.priceChange);
  let list = ctx.target.list;
  if (priced.length && !list) list = await createBaseList(conn, complexId);
  await inChunks(priced, (chunk) => conn.query(
    `INSERT INTO product_prices (price_list_id, product_id, precio, margen_aplicado) VALUES ?
     ON DUPLICATE KEY UPDATE precio = VALUES(precio), margen_aplicado = NULL`,
    [chunk.map((p) => [list.id, productId.get(p.sku), p.precio, null])],
  ));
  return { list, relaciones, precios: priced.length };
}
