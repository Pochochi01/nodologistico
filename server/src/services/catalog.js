import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import { HttpError } from '../utils/http.js';
import { AVAILABLE_STOCK_BY_COMPLEX_SQL } from './stock.js';
import { EFFECTIVE_PRICES_SQL } from './pricing.js';
import { imageUrls, jpgPath } from './media.js';
import { fmtMoneyPlain } from '../utils/money.js';

/**
 * Datos del catálogo (fuente única para: catálogo público, revista web y revista PDF).
 * Nunca expone costos. Precio según el canal configurado (o MINORISTA); stock solo si `mostrar_stock`.
 */
/** Crea la configuración (privada) del catálogo para un complejo nuevo. Idempotente. */
export async function ensureCatalogSettings(conn, complexId, nombre) {
  const base = String(nombre).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'catalogo';
  await conn.query('INSERT IGNORE INTO catalog_settings (complex_id, slug, titulo) VALUES (?,?,?)', [complexId, `${base}-${complexId}`, nombre]);
}

export async function loadSettingsBySlug(db, slug, { requirePublic = true } = {}) {
  const [[s]] = await db.query(
    `SELECT cs.*, c.nombre AS complejo, c.activo AS complejo_activo FROM catalog_settings cs JOIN complexes c ON c.id = cs.complex_id WHERE cs.slug = ?`, [slug]);
  if (!s || !s.complejo_activo || (requirePublic && !s.publico)) throw new HttpError(404, 'Catálogo no disponible');
  return s;
}

export async function catalogData(db, settings, { categoryIds = null, soloDestacados = false } = {}) {
  const cid = settings.complex_id;
  const [[ch]] = settings.sales_channel_id
    ? [[{ id: settings.sales_channel_id }]]
    : await db.query(`SELECT id FROM sales_channels WHERE complex_id = ? AND codigo = 'MINORISTA'`, [cid]);
  const where = ['p.complex_id = ?', 'p.activo = 1'];
  const params = [ch?.id ?? 0, cid, cid, cid];
  if (categoryIds?.length) { where.push('p.category_id IN (?)'); params.push(categoryIds); }
  if (soloDestacados) where.push('p.destacado = 1');

  const [rows] = await db.query(
    `SELECT p.id, p.sku, p.nombre_producto AS nombre, p.descripcion, p.unidad_medida, p.destacado, p.category_id,
            c.nombre AS categoria, c.orden AS categoria_orden,
            pr.precio, COALESCE(dep.disponible, 0) AS stock, img.archivo AS imagen
       FROM products p
       LEFT JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
       LEFT JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL AND c.activo = 1
       LEFT JOIN (${AVAILABLE_STOCK_BY_COMPLEX_SQL}) dep ON dep.product_id = p.id
       LEFT JOIN product_images img ON img.product_id = p.id AND img.principal_key IS NOT NULL
      WHERE ${where.join(' AND ')}
      ORDER BY p.destacado DESC, c.orden IS NULL, c.orden, c.nombre, p.nombre_producto`,
    params);
  const [categorias] = await db.query(
    `SELECT id, nombre, slug FROM categories WHERE complex_id = ? AND activo = 1 AND deleted_at IS NULL ORDER BY orden, nombre`, [cid]);
  const [banners] = await db.query(
    `SELECT id, archivo, titulo FROM catalog_banners WHERE complex_id = ? AND activo = 1 AND deleted_at IS NULL ORDER BY orden, id`, [cid]);

  return {
    _logo: settings.logo_archivo,
    catalogo: {
      slug: settings.slug, titulo: settings.titulo, subtitulo: settings.subtitulo, complejo: settings.complejo,
      mostrar_precios: Boolean(settings.mostrar_precios), mostrar_stock: Boolean(settings.mostrar_stock),
      whatsapp: settings.whatsapp, email: settings.email_pedidos ? true : null, logo: imageUrls(cid, settings.logo_archivo),
    },
    categorias,
    banners: banners.map((b) => ({ id: b.id, titulo: b.titulo, ...imageUrls(cid, b.archivo), _archivo: b.archivo })),
    productos: rows
      .filter((r) => r.precio !== null || !settings.mostrar_precios)
      .map((r) => ({
        id: r.id, sku: r.sku, nombre: r.nombre, descripcion: r.descripcion, unidad_medida: r.unidad_medida,
        destacado: Boolean(r.destacado), category_id: r.category_id, categoria: r.categoria,
        precio: settings.mostrar_precios ? Number(r.precio) : null,
        stock: settings.mostrar_stock ? Number(r.stock) : null,
        disponible: Number(r.stock) > 0,
        imagen: imageUrls(cid, r.imagen), _imagen: r.imagen,
      })),
  };
}

/** Precios del catálogo para un conjunto de productos (para cotizar un pedido enviado). */
export async function priceMap(db, settings, productIds) {
  const data = await catalogData(db, settings);
  return new Map(data.productos.filter((p) => productIds.includes(p.id)).map((p) => [p.id, p]));
}

// ------------------------------------------------------------------ Revista PDF

const A4 = { w: 595.28, h: 841.89 };
const M = 36;
const INK = '#0f172a';
const MUTED = '#64748b';
const ACCENT = '#0f766e';

/**
 * Genera la revista PDF (stream) con las mismas "cards" que el catálogo web.
 * opts: { portada, destacados, categorias: [ids] | null, banners }
 */
export function renderMagazine(res, data, complexId, opts) {
  const doc = new PDFDocument({ size: 'A4', margin: M, info: { Title: data.catalogo.titulo, Author: data.catalogo.complejo } });
  doc.pipe(res);
  const img = (base) => {
    const p = base && jpgPath(complexId, base);
    return p && fs.existsSync(p) ? p : null;
  };
  // Pie dentro del margen inferior: se anula el margen mientras se escribe, si no pdfkit agrega una página en blanco
  const footer = () => {
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.fontSize(8).fillColor(MUTED).text(`${data.catalogo.titulo} · ${new Date().toLocaleDateString('es-AR')}`, M, A4.h - M + 10, { width: A4.w - 2 * M, align: 'center', lineBreak: false });
    doc.page.margins.bottom = bottom;
  };

  // Portada
  if (opts.portada !== false) {
    doc.rect(0, 0, A4.w, A4.h).fill('#f8fafc');
    const logo = img(data.catalogo.logo && data._logo);
    if (logo) doc.image(logo, A4.w / 2 - 60, 120, { fit: [120, 120], align: 'center' });
    doc.fillColor(INK).fontSize(34).font('Helvetica-Bold').text(data.catalogo.titulo, M, logo ? 270 : 220, { width: A4.w - 2 * M, align: 'center' });
    if (data.catalogo.subtitulo) doc.moveDown(0.5).fontSize(14).font('Helvetica').fillColor(MUTED).text(data.catalogo.subtitulo, { width: A4.w - 2 * M, align: 'center' });
    const banner = opts.banners !== false && data.banners[0] && img(data.banners[0]._archivo);
    if (banner) doc.image(banner, M, 420, { fit: [A4.w - 2 * M, (A4.w - 2 * M) / 3], align: 'center' });
    const contacto = [data.catalogo.whatsapp && `WhatsApp +${data.catalogo.whatsapp}`].filter(Boolean).join('   ');
    if (contacto) doc.fontSize(11).fillColor(ACCENT).text(contacto, M, A4.h - 120, { width: A4.w - 2 * M, align: 'center' });
    doc.fontSize(9).fillColor(MUTED).text(`Precios vigentes al ${new Date().toLocaleDateString('es-AR')}. Sujetos a disponibilidad.`, M, A4.h - 90, { width: A4.w - 2 * M, align: 'center' });
  }

  const sections = [];
  if (opts.destacados !== false) {
    const d = data.productos.filter((p) => p.destacado);
    if (d.length) sections.push({ titulo: 'Destacados', productos: d });
  }
  const cats = opts.categorias ? data.categorias.filter((c) => opts.categorias.includes(c.id)) : data.categorias;
  for (const c of cats) {
    const ps = data.productos.filter((p) => p.category_id === c.id);
    if (ps.length) sections.push({ titulo: c.nombre, productos: ps });
  }
  if (!opts.categorias) {
    const sin = data.productos.filter((p) => !p.category_id);
    if (sin.length) sections.push({ titulo: 'Otros productos', productos: sin });
  }

  // Grilla de cards: 2 columnas × 3 filas por página
  const cols = 2; const gap = 14;
  const cw = (A4.w - 2 * M - gap) / cols; const ch = 230;
  for (const s of sections) {
    doc.addPage();
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(20).text(s.titulo, M, M);
    doc.moveTo(M, M + 28).lineTo(A4.w - M, M + 28).lineWidth(2).strokeColor(ACCENT).stroke();
    let y = M + 42; let col = 0;
    for (const p of s.productos) {
      if (y + ch > A4.h - M - 10) { footer(); doc.addPage(); y = M; col = 0; }
      const x = M + col * (cw + gap);
      doc.roundedRect(x, y, cw, ch, 8).lineWidth(0.7).strokeColor('#e2e8f0').stroke();
      const photo = img(p._imagen);
      if (photo) doc.image(photo, x + 10, y + 10, { fit: [cw - 20, 120], align: 'center', valign: 'center' });
      else doc.rect(x + 10, y + 10, cw - 20, 120).fill('#f1f5f9').fillColor(MUTED).fontSize(9).text('Sin imagen', x + 10, y + 64, { width: cw - 20, align: 'center' });
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(11).text(p.nombre, x + 12, y + 138, { width: cw - 24, height: 28, ellipsis: true });
      if (p.descripcion) doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(p.descripcion, x + 12, y + 168, { width: cw - 24, height: 30, ellipsis: true });
      doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`SKU ${p.sku}${p.destacado ? '  ·  Destacado' : ''}`, x + 12, y + ch - 22, { width: cw / 2, lineBreak: false });
      if (p.precio !== null) doc.font('Helvetica-Bold').fontSize(14).fillColor(ACCENT).text(fmtMoneyPlain(p.precio), x + cw / 2, y + ch - 26, { width: cw / 2 - 12, align: 'right', lineBreak: false });
      col += 1;
      if (col === cols) { col = 0; y += ch + gap; }
    }
    footer();
  }
  if (!sections.length) { doc.addPage(); doc.fontSize(14).fillColor(MUTED).text('No hay productos para las opciones elegidas.', M, M); }
  doc.end();
}
