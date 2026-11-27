import { pool, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { round2, validateItems } from '../utils/items.js';
import { fmtMoneyPlain } from '../utils/money.js';
import { catalogData, loadSettingsBySlug, priceMap, renderMagazine } from '../services/catalog.js';
import { sendMail } from '../services/mailer.js';
import { stripPrivate } from './catalogAdmin.controller.js';
import { cached, complexKey } from '../services/cache.js';

/**
 * Endpoints PÚBLICOS (sin login) del catálogo y la revista: /api/public/catalog/:slug…
 * Solo responden si el complejo habilitó su catálogo público. Nunca exponen costos ni datos internos.
 */
export async function getCatalog(req, res) {
  const s = await loadSettingsBySlug(pool, req.params.slug);
  res.set('Cache-Control', 'public, max-age=30');
  res.json(await cached(complexKey(s.complex_id, `catalog:${s.slug}`), 30_000, async () => stripPrivate(await catalogData(pool, s))));
}

/** Revista PDF: ?portada=0|1 &destacados=0|1 &banners=0|1 &categorias=1,2 */
export async function magazinePdf(req, res) {
  const s = await loadSettingsBySlug(pool, req.params.slug);
  const categorias = req.query.categorias ? String(req.query.categorias).split(',').map(Number).filter(Boolean) : null;
  const data = await cached(complexKey(s.complex_id, `magazine:${s.slug}:${categorias?.join(',') || 'all'}`), 30_000, () => catalogData(pool, s, { categoryIds: categorias }));
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `${req.query.descargar === '1' ? 'attachment' : 'inline'}; filename="catalogo-${s.slug}.pdf"`);
  renderMagazine(res, data, s.complex_id, {
    portada: req.query.portada !== '0', destacados: req.query.destacados !== '0', banners: req.query.banners !== '0', categorias,
  });
}

function buildMessage(s, contacto, lines, total) {
  const rows = lines.map((l) => `• ${l.cantidad} × ${l.nombre}${l.precio !== null ? ` (${fmtMoneyPlain(l.precio)} c/u)` : ''}`);
  return [
    `Hola ${s.titulo}, quiero hacer este pedido:`, '', ...rows, '',
    total !== null ? `Total estimado: ${fmtMoneyPlain(total)}` : null,
    `Nombre: ${contacto.nombre}`, contacto.telefono ? `Teléfono: ${contacto.telefono}` : null, contacto.email ? `Email: ${contacto.email}` : null,
    contacto.mensaje ? `Comentario: ${contacto.mensaje}` : null,
  ].filter((x) => x !== null).join('\n');
}

/**
 * Pedido desde el catálogo público: { canal: WHATSAPP|EMAIL|FORMULARIO, nombre, telefono?, email?, mensaje?, items, website (honeypot) }
 * Siempre queda guardado en el historial. WHATSAPP devuelve el enlace wa.me con el mensaje armado;
 * EMAIL se envía por SMTP si está configurado (si no, devuelve mailto para el cliente de correo del visitante).
 */
export async function createRequest(req, res) {
  const s = await loadSettingsBySlug(pool, req.params.slug);
  const b = req.body || {};
  if (b.website) throw new HttpError(400, 'Solicitud rechazada'); // honeypot anti-bots
  const canal = b.canal;
  if (!['WHATSAPP', 'EMAIL', 'FORMULARIO'].includes(canal)) throw new HttpError(400, 'Canal inválido');
  if (canal === 'WHATSAPP' && !s.whatsapp) throw new HttpError(422, 'Este catálogo no recibe pedidos por WhatsApp');
  if (canal === 'EMAIL' && !s.email_pedidos) throw new HttpError(422, 'Este catálogo no recibe pedidos por email');
  const contacto = {
    nombre: String(b.nombre || '').trim().slice(0, 160),
    telefono: String(b.telefono || '').replace(/[^\d+]/g, '').slice(0, 40) || null,
    email: String(b.email || '').trim().toLowerCase().slice(0, 160) || null,
    mensaje: String(b.mensaje || '').trim().slice(0, 1000) || null,
  };
  if (contacto.nombre.length < 2) throw new HttpError(400, 'Indique su nombre');
  if (!contacto.telefono && !contacto.email) throw new HttpError(400, 'Indique un teléfono o email de contacto');
  if (contacto.telefono && contacto.telefono.replace(/\D/g, '').length < 6) throw new HttpError(400, 'Teléfono inválido');
  if (contacto.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contacto.email)) throw new HttpError(400, 'Email inválido');

  const result = await withTransaction(async (conn) => {
    const items = await validateItems(conn, s.complex_id, b.items);
    if (items.length > 100) throw new HttpError(400, 'Demasiados productos en un pedido');
    const prices = await priceMap(conn, s, items.map((i) => i.product_id));
    const lines = items.map((i) => {
      const p = prices.get(i.product_id);
      if (!p) throw new HttpError(422, 'Hay productos que no están en el catálogo');
      return { ...i, nombre: p.nombre, precio: p.precio };
    });
    const total = s.mostrar_precios ? round2(lines.reduce((a, l) => a + (l.precio || 0) * l.cantidad, 0)) : null;
    const [r] = await conn.query(
      `INSERT INTO catalog_requests (complex_id, canal, nombre, telefono, email, mensaje, total_estimado, ip) VALUES (?,?,?,?,?,?,?,?)`,
      [s.complex_id, canal, contacto.nombre, contacto.telefono, contacto.email, contacto.mensaje, total, req.ip || null]);
    await conn.query('INSERT INTO catalog_request_items (request_id, product_id, cantidad, precio_unitario) VALUES ?',
      [lines.map((l) => [r.insertId, l.product_id, l.cantidad, l.precio])]);
    return { id: r.insertId, lines, total };
  });

  const text = buildMessage(s, contacto, result.lines, result.total);
  const out = { id: result.id, total_estimado: result.total };
  if (canal === 'WHATSAPP') out.whatsapp_url = `https://wa.me/${s.whatsapp}?text=${encodeURIComponent(text)}`;
  if (canal === 'EMAIL') {
    const sent = await sendMail({ to: s.email_pedidos, subject: `Pedido desde el catálogo #${result.id} — ${contacto.nombre}`, text, replyTo: contacto.email || undefined });
    if (sent) await pool.query('UPDATE catalog_requests SET email_enviado = 1 WHERE id = ?', [result.id]);
    out.email_enviado = sent;
    if (!sent) out.mailto_url = `mailto:${s.email_pedidos}?subject=${encodeURIComponent(`Pedido catálogo #${result.id}`)}&body=${encodeURIComponent(text)}`;
  }
  res.status(201).json(out);
}
