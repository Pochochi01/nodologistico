import { logError } from './logger.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Envuelve handlers async para propagar errores al middleware global. */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Valida campos requeridos en req.body. */
export function requireFields(body, fields) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || body[f] === '');
  if (missing.length) throw new HttpError(400, `Campos requeridos: ${missing.join(', ')}`);
}

export function errorHandler(err, req, res, _next) {
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false, message: 'Registro duplicado', error: 'Registro duplicado' });
  if (err.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ success: false, message: 'El registro está en uso y no puede eliminarse', error: 'El registro está en uso y no puede eliminarse' });
  if (err.code === 'ER_NO_REFERENCED_ROW_2') return res.status(400).json({ success: false, message: 'Referencia inválida', error: 'Referencia inválida' });
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') return res.status(400).json({ success: false, message: 'Valor fuera de rango', error: 'Valor fuera de rango' });
  if (err.code === 'ER_LOCK_DEADLOCK' || err.code === 'ER_LOCK_WAIT_TIMEOUT') {
    logError(err, req);
    return res.status(409).json({ success: false, message: 'Operación concurrente sobre el mismo stock, reintente', error: 'Operación concurrente sobre el mismo stock, reintente' });
  }
  const status = err.status || 500;
  if (status === 500) logError(err, req);
  const message = status === 500 ? 'Error interno del servidor' : err.message;
  // Uniform shape { success: false, message } (+ the historical `error` key the client already reads)
  res.status(status).json({ success: false, message, error: message, details: err.details });
}
