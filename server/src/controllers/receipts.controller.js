import { pool } from '../config/db.js';
import { audit } from '../services/audit.js';
import { loadReceipt, receiptFileName, receiptPdf, shareMessage, signReceiptLink, verifyReceiptLink, waPhone } from '../services/receipts.js';

/**
 * Payment receipts (A4 PDF) — services/receipts.js
 *   GET /receipts/:tipo/:id/pdf      authenticated download / print (?descargar=1 → attachment)
 *   GET /receipts/:tipo/:id/share    data to share: signed public link, customer's WhatsApp number, message (audited)
 *   GET /public/receipts/:token      public PDF behind a signed, expiring link (what the customer opens from WhatsApp)
 */
const sendPdf = (res, r, download) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${receiptFileName(r)}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  receiptPdf(r).pipe(res);
};

export async function pdf(req, res) {
  const r = await loadReceipt(pool, req.complexId, req.params.tipo, Number(req.params.id), req.user);
  sendPdf(res, r, req.query.descargar === '1');
}

export async function share(req, res) {
  const r = await loadReceipt(pool, req.complexId, req.params.tipo, Number(req.params.id), req.user);
  const { token, vence } = signReceiptLink({ tipo: r.tipo, id: r.id, complexId: req.complexId });
  await audit(pool, req, { entidad: r.tipo === 'venta' ? 'sale' : 'payment', entidadId: r.id, accion: 'COMPROBANTE_COMPARTIDO',
    detalle: { numero: r.numero, canal: req.query.canal === 'archivo' ? 'archivo' : 'whatsapp', vence } });
  res.json({
    numero: r.numero, titulo: r.titulo, archivo: receiptFileName(r), cliente: r.cliente.nombre,
    telefono: waPhone(r.cliente.telefono), path: `/api/public/receipts/${token}`, vence,
    mensaje: shareMessage(r, '{url}'), // the client puts the absolute URL (its own origin) in place of {url}
  });
}

export async function publicPdf(req, res) {
  const { tipo, id, complexId } = verifyReceiptLink(req.params.token);
  const r = await loadReceipt(pool, complexId, tipo, id);
  sendPdf(res, r, req.query.descargar === '1');
}
