import crypto from 'node:crypto';
import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import { HttpError } from '../utils/http.js';
import { fmtMoneyPlain } from '../utils/money.js';
import { jpgPath } from './media.js';

/**
 * Payment receipts as A4 portrait PDF (pdfkit, server side → the SAME file is printed, downloaded and shared).
 *   venta  comprobante de venta: items, IVA, total, payments (number = sales.numero)
 *   pago   recibo de cobranza de cuenta corriente (number = R-<payment id, 8 digits>)
 * Every receipt carries: logo, complex data, customer, date, concept, amount, payment method(s), number, notes.
 *
 * Sharing (WhatsApp, desktop): a SIGNED, expiring public link (HMAC-SHA256) to the PDF, so it can travel in a wa.me
 * message without exposing the API or a session. The token only names {tipo, id, complejo, vencimiento}: it cannot be
 * forged or widened, and it expires (RECEIPT_LINK_DAYS, default 30). Mobile shares the PDF file itself (Web Share API).
 */
export const RECEIPT_TYPES = ['venta', 'pago'];
const LINK_DAYS = Math.min(Math.max(Number(process.env.RECEIPT_LINK_DAYS) || 30, 1), 365);
const METODO = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', TRANSFERENCIA: 'Transferencia', OTRO: 'Otro' };
const CONDICION = { CONTADO: 'Contado', PARCIAL: 'Pago parcial', CUENTA_CORRIENTE: 'Cuenta corriente' };
const money = (v) => fmtMoneyPlain(v).replace(/−/g, '-');
const fmtDate = (d) => new Date(d).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: process.env.TZ || 'America/Argentina/Buenos_Aires' });

// ------------------------------------------------------------------ data

async function complexHeader(db, complexId) {
  const [[c]] = await db.query(
    `SELECT c.nombre, c.ubicacion, cs.whatsapp, cs.email_pedidos, cs.logo_archivo
       FROM complexes c LEFT JOIN catalog_settings cs ON cs.complex_id = c.id WHERE c.id = ?`, [complexId]);
  const logo = c?.logo_archivo ? jpgPath(complexId, c.logo_archivo) : null;
  return { nombre: c?.nombre || 'NodoLogístico', ubicacion: c?.ubicacion || null, whatsapp: c?.whatsapp || null, email: c?.email_pedidos || null,
    logo: logo && fs.existsSync(logo) ? logo : null };
}

/** PV users only see receipts of their own point of sale (same rule as GET /sales/:id). */
const posAllowed = (user, posId) => !user || user.rol !== 'PUNTO_VENTA' || posId === user.point_of_sale_id;

export async function loadReceipt(db, complexId, tipo, id, user = null) {
  if (!RECEIPT_TYPES.includes(tipo)) throw new HttpError(404, 'Comprobante inexistente');
  const empresa = await complexHeader(db, complexId);
  if (tipo === 'venta') {
    const [[s]] = await db.query(
      `SELECT s.id, s.numero, s.created_at, s.total, s.descuento, s.condicion, s.estado, s.point_of_sale_id, s.observaciones,
              c.nombre AS cliente, c.dni, c.telefono, c.direccion, u.nombre AS usuario, pos.nombre AS punto_venta, pos.codigo AS pos_codigo, pos.direccion AS pos_direccion
         FROM sales s JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
        WHERE s.id = ? AND s.complex_id = ?`, [id, complexId]);
    if (!s || !posAllowed(user, s.point_of_sale_id)) throw new HttpError(404, 'Comprobante no encontrado');
    const [[items], [pagos]] = await Promise.all([
      db.query(
        `SELECT p.sku, p.nombre_producto, si.precio_unitario, si.cantidad - si.cantidad_anulada AS cantidad, si.alicuota_iva
           FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id = ? AND si.cantidad > si.cantidad_anulada ORDER BY p.nombre_producto`, [s.id]),
      db.query('SELECT metodo, monto, concepto FROM payments WHERE sale_id = ? ORDER BY id', [s.id]),
    ]);
    return {
      tipo, id: s.id, titulo: 'Comprobante de venta', numero: s.numero, fecha: s.created_at, empresa,
      sucursal: `${s.pos_codigo} · ${s.punto_venta}${s.pos_direccion ? ` · ${s.pos_direccion}` : ''}`,
      cliente: { nombre: s.cliente, documento: s.dni, telefono: s.telefono, direccion: s.direccion },
      concepto: `Venta de mercadería · ${CONDICION[s.condicion] || s.condicion}`,
      estado: s.estado === 'CERRADA' ? null : s.estado.replace(/_/g, ' '),
      items: items.map((i) => ({ ...i, cantidad: Number(i.cantidad), subtotal: Number(i.precio_unitario) * Number(i.cantidad) })),
      descuento: Number(s.descuento) || 0, importe: Number(s.total),
      pagos: pagos.map((p) => ({ metodo: METODO[p.metodo] || p.metodo, monto: Number(p.monto), devolucion: p.concepto === 'DEVOLUCION' })),
      observaciones: s.observaciones || null, usuario: s.usuario,
    };
  }
  const [[p]] = await db.query(
    `SELECT py.id, py.created_at, py.monto, py.metodo, py.observaciones, py.concepto, c.nombre AS cliente, c.dni, c.telefono, c.direccion,
            u.nombre AS usuario, pos.id AS point_of_sale_id, pos.nombre AS punto_venta, pos.codigo AS pos_codigo, pos.direccion AS pos_direccion
       FROM payments py JOIN customers c ON c.id = py.customer_id JOIN users u ON u.id = py.user_id
       JOIN cash_sessions cs ON cs.id = py.session_id JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
      WHERE py.id = ? AND py.complex_id = ? AND py.concepto = 'COBRANZA'`, [id, complexId]);
  if (!p || !posAllowed(user, p.point_of_sale_id)) throw new HttpError(404, 'Comprobante no encontrado');
  return {
    tipo, id: p.id, titulo: 'Recibo de pago', numero: `R-${String(p.id).padStart(8, '0')}`, fecha: p.created_at, empresa,
    sucursal: `${p.pos_codigo} · ${p.punto_venta}${p.pos_direccion ? ` · ${p.pos_direccion}` : ''}`,
    cliente: { nombre: p.cliente, documento: p.dni, telefono: p.telefono, direccion: p.direccion },
    concepto: 'Pago a cuenta corriente', estado: null, items: [], descuento: 0, importe: Number(p.monto),
    pagos: [{ metodo: METODO[p.metodo] || p.metodo, monto: Number(p.monto) }],
    observaciones: p.observaciones || null, usuario: p.usuario,
  };
}

// ------------------------------------------------------------------ PDF (A4 portrait)

const INK = '#0f172a'; const MUTED = '#64748b'; const LINE = '#e2e8f0';

export function receiptPdf(r) {
  const M = 42; // ≈15 mm: inside the printable area of office printers
  const doc = new PDFDocument({ size: 'A4', layout: 'portrait', margin: M, bufferPages: true,
    info: { Title: `${r.titulo} ${r.numero}`, Author: r.empresa.nombre, Subject: r.concepto } });
  const W = doc.page.width - 2 * M;
  const bottom = () => doc.page.height - M - 30; // room for the footer
  const ensure = (h) => { if (doc.y + h > bottom()) doc.addPage(); };

  // Header: logo + complex · receipt box
  let y = M;
  let tx = M;
  if (r.empresa.logo) { try { doc.image(r.empresa.logo, M, y, { fit: [64, 64] }); tx = M + 76; } catch { /* unreadable logo: header without it */ } }
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(16).text(r.empresa.nombre, tx, y, { width: W * 0.55 - (tx - M) });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  for (const l of [r.empresa.ubicacion, r.sucursal, [r.empresa.whatsapp && `WhatsApp +${r.empresa.whatsapp}`, r.empresa.email].filter(Boolean).join(' · ')].filter(Boolean)) {
    doc.text(l, tx, doc.y + 1, { width: W * 0.55 - (tx - M) });
  }
  const bx = M + W * 0.6; const bw = W * 0.4;
  doc.roundedRect(bx, y, bw, 70, 6).lineWidth(1).stroke(INK);
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(r.titulo.toUpperCase(), bx + 10, y + 10, { width: bw - 20, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(12).text(`N.º ${r.numero}`, bx + 10, y + 30, { width: bw - 20, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(fmtDate(r.fecha), bx + 10, y + 48, { width: bw - 20, align: 'center' });
  doc.y = Math.max(doc.y, y + 78);
  doc.moveTo(M, doc.y).lineTo(M + W, doc.y).lineWidth(1.5).stroke(INK);
  doc.moveDown(0.8);
  if (r.estado) { doc.fillColor('#be123c').font('Helvetica-Bold').fontSize(11).text(`*** ${r.estado} ***`, M, doc.y, { width: W, align: 'center' }); doc.moveDown(0.5); }

  // Customer + concept
  const field = (k, v, x, w) => {
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(k.toUpperCase(), x, doc.y, { width: w });
    doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(v || '—', x, doc.y, { width: w });
  };
  const top = doc.y;
  field('Cliente', r.cliente.nombre, M, W / 2 - 10);
  doc.moveDown(0.3); field('Documento', r.cliente.documento, M, W / 2 - 10);
  const leftEnd = doc.y;
  doc.y = top;
  field('Teléfono', r.cliente.telefono, M + W / 2, W / 2);
  doc.moveDown(0.3); field('Dirección', r.cliente.direccion, M + W / 2, W / 2);
  doc.y = Math.max(doc.y, leftEnd) + 10;
  field('Concepto', r.concepto, M, W);
  doc.moveDown(0.8);

  // Items (sales): header repeated on new pages, rows never split
  if (r.items.length) {
    const cols = [{ k: 'Producto', w: W * 0.5 }, { k: 'Cant.', w: W * 0.1, a: 'right' }, { k: 'Precio unit.', w: W * 0.2, a: 'right' }, { k: 'Subtotal', w: W * 0.2, a: 'right' }];
    const head = () => {
      const hy = doc.y; doc.rect(M, hy, W, 18).fill(INK);
      let x = M; doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#fff');
      for (const c of cols) { doc.text(c.k, x + 5, hy + 5, { width: c.w - 10, align: c.a || 'left', lineBreak: false }); x += c.w; }
      doc.y = hy + 20;
    };
    ensure(40); head();
    doc.font('Helvetica').fontSize(9);
    for (const it of r.items) {
      const name = `${it.nombre_producto}  (${it.sku} · IVA ${Number(it.alicuota_iva)}%)`;
      const h = Math.max(16, doc.heightOfString(name, { width: cols[0].w - 10 }) + 6);
      if (doc.y + h > bottom()) { doc.addPage(); head(); doc.font('Helvetica').fontSize(9); }
      const ry = doc.y; let x = M;
      const vals = [name, String(it.cantidad), money(it.precio_unitario), money(it.subtotal)];
      cols.forEach((c, i) => { doc.fillColor(INK).text(vals[i], x + 5, ry + 3, { width: c.w - 10, align: c.a || 'left' }); x += c.w; });
      doc.y = ry + h; doc.moveTo(M, doc.y).lineTo(M + W, doc.y).lineWidth(0.5).stroke(LINE);
    }
    doc.moveDown(0.6);
  }

  // Totals + payments: kept together (moved to a new page as a block if they do not fit)
  const pagosH = 16 * (r.pagos.length + 1) + (r.descuento ? 16 : 0) + 40;
  ensure(pagosH);
  const lx = M + W * 0.45; const lw = W * 0.55;
  const line = (k, v, bold = false) => {
    const ly = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 13 : 10).fillColor(INK).text(k, lx, ly, { width: lw * 0.6 });
    doc.text(v, lx + lw * 0.6, ly, { width: lw * 0.4, align: 'right' });
    doc.y = ly + (bold ? 22 : 16);
  };
  if (r.descuento) line('Descuento', `-${money(r.descuento)}`);
  doc.moveTo(lx, doc.y).lineTo(M + W, doc.y).lineWidth(1).stroke(INK); doc.y += 6;
  line('IMPORTE', money(r.importe), true);
  for (const p of r.pagos) line(`${p.devolucion ? 'Devolución' : 'Medio de pago'}: ${p.metodo}`, money(p.monto));
  if (!r.pagos.length) line('Medio de pago', 'Cuenta corriente');

  // Notes
  if (r.observaciones) {
    doc.moveDown(0.8);
    ensure(50);
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text('OBSERVACIONES', M, doc.y, { width: W });
    doc.font('Helvetica').fontSize(10).fillColor(INK).text(r.observaciones, M, doc.y, { width: W });
  }

  // Footer on every page (inside the bottom margin: disable it while writing or pdfkit adds a blank page)
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const mb = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    doc.moveTo(M, doc.page.height - M + 2).lineTo(M + W, doc.page.height - M + 2).lineWidth(0.5).stroke(LINE);
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
      .text(`${r.empresa.nombre} · ${r.titulo} N.º ${r.numero} · Emitido por ${r.usuario}`, M, doc.page.height - M + 7, { width: W * 0.8, lineBreak: false, ellipsis: true })
      .text(`Página ${i + 1} de ${range.count}`, M + W * 0.8, doc.page.height - M + 7, { width: W * 0.2, align: 'right', lineBreak: false })
      .text('Documento no válido como factura.', M, doc.page.height - M + 17, { width: W, lineBreak: false });
    doc.page.margins.bottom = mb;
  }
  doc.end();
  return doc;
}

export const receiptFileName = (r) => `${r.tipo === 'venta' ? 'comprobante' : 'recibo'}-${String(r.numero).replace(/[^\w-]+/g, '_')}.pdf`;

// ------------------------------------------------------------------ signed public link

const secret = () => {
  const s = process.env.RECEIPT_LINK_SECRET || process.env.JWT_SECRET;
  if (!s) throw new HttpError(500, 'Configuración incompleta: falta RECEIPT_LINK_SECRET / JWT_SECRET');
  return crypto.createHash('sha256').update(`receipt-link:${s}`).digest(); // own key: a receipt token is never a JWT
};
const b64 = (b) => Buffer.from(b).toString('base64url');

export function signReceiptLink({ tipo, id, complexId }, days = LINK_DAYS) {
  const payload = b64(JSON.stringify({ t: tipo, i: Number(id), c: Number(complexId), e: Math.floor(Date.now() / 1000) + days * 86400 }));
  const sig = b64(crypto.createHmac('sha256', secret()).update(payload).digest());
  return { token: `${payload}.${sig}`, vence: new Date((Math.floor(Date.now() / 1000) + days * 86400) * 1000).toISOString() };
}

export function verifyReceiptLink(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) throw new HttpError(404, 'Enlace inválido');
  const expected = crypto.createHmac('sha256', secret()).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new HttpError(404, 'Enlace inválido');
  let d;
  try { d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw new HttpError(404, 'Enlace inválido'); }
  if (!RECEIPT_TYPES.includes(d.t) || !Number.isInteger(d.i) || !Number.isInteger(d.c)) throw new HttpError(404, 'Enlace inválido');
  if (d.e < Date.now() / 1000) throw new HttpError(410, 'El enlace del comprobante venció: pedile al comercio que lo reenvíe');
  return { tipo: d.t, id: d.i, complexId: d.c };
}

/** Text for WhatsApp (plain; the link goes last so WhatsApp shows its preview). */
export function shareMessage(r, url) {
  return [
    `${r.empresa.nombre}`,
    `${r.titulo} N.º ${r.numero} · ${fmtDate(r.fecha)}`,
    `Cliente: ${r.cliente.nombre}`,
    `Importe: ${money(r.importe)}`,
    url ? `Descargá el comprobante (PDF): ${url}` : null,
  ].filter(Boolean).join('\n');
}

/** Customer phone → wa.me digits (AR: adds 54 when missing and drops the leading 0 / the 15 of mobiles is kept as typed). */
export function waPhone(raw, defaultCountry = process.env.WHATSAPP_DEFAULT_COUNTRY || '54') {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = defaultCountry + d.slice(1);
  else if (d.length <= 10) d = defaultCountry + d;
  return d.length >= 8 && d.length <= 15 ? d : null;
}
