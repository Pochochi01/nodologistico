import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Logger de errores en formato JSON por línea (apto para ingestión en ELK/Loki).
 * Archivo: server/logs/error-YYYY-MM-DD.log (rotación diaria simple). También escribe a consola.
 */
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../logs');
try { fs.mkdirSync(dir, { recursive: true }); } catch { /* sin permisos: solo consola */ }

/**
 * Evento operativo (no error): misma salida JSON por línea, archivo app-YYYY-MM-DD.log.
 * level: 'info' | 'warn'. `data` no debe contener secretos (contraseñas, tokens).
 */
export function logEvent(level, msg, data = {}) {
  const entry = { ts: new Date().toISOString(), level, msg, ...data };
  if (level === 'warn') console.warn(`[${entry.ts}] WARN ${msg}`);
  try {
    fs.appendFileSync(path.join(dir, `app-${entry.ts.slice(0, 10)}.log`), `${JSON.stringify(entry)}\n`);
  } catch { /* no bloquear la operación por fallas de disco */ }
}

export function logError(err, req) {
  const entry = {
    ts: new Date().toISOString(),
    level: 'error',
    msg: err?.message,
    code: err?.code,
    stack: err?.stack?.split('\n').slice(0, 8).join('\n'),
    method: req?.method,
    url: req?.originalUrl?.replace(/([?&]token=)[^&]+/, '$1[REDACTADO]'),
    user_id: req?.user?.id,
    complex_id: req?.complexId,
    ip: req?.ip,
  };
  console.error(`[${entry.ts}] ${entry.method || ''} ${entry.url || ''} → ${entry.msg}`);
  try {
    fs.appendFileSync(path.join(dir, `error-${entry.ts.slice(0, 10)}.log`), `${JSON.stringify(entry)}\n`);
  } catch { /* no bloquear la respuesta por fallas de disco */ }
}
