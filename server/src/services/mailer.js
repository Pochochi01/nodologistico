import nodemailer from 'nodemailer';
import { logError } from '../utils/logger.js';

/**
 * Envío de correo opcional. Si SMTP_HOST no está configurado, no se envía (el pedido igual queda guardado
 * y el frontend ofrece abrir el cliente de correo con mailto).
 * .env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, SMTP_SECURE
 */
let transport;
export const mailEnabled = () => Boolean(process.env.SMTP_HOST);

function getTransport() {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

/** Devuelve true si se envió. Nunca lanza: un fallo de correo no debe perder el pedido. */
export async function sendMail({ to, subject, text, replyTo }) {
  if (!mailEnabled() || !to) return false;
  try {
    await getTransport().sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text, replyTo });
    return true;
  } catch (e) {
    logError(e);
    return false;
  }
}
