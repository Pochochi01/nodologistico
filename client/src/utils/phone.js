/**
 * Phones with a fixed +549 prefix (mirror of server/src/utils/phone.js: same rules and messages).
 * The user only types area code + number (10 digits, without the 0 or the 15).
 */
export const PHONE_PREFIX = '+549';

export const phoneDigits = (s) => String(s ?? '').replace(/[\s\-().]/g, '');

/** Error for the local part or null (empty = no phone). */
export function phoneError(local) {
  const d = phoneDigits(local);
  if (!d) return null;
  if (!/^\d+$/.test(d)) return 'El teléfono solo puede tener números';
  if (d.startsWith('0')) return 'Ingrese el código de área sin el 0 inicial';
  if (d.length !== 10) return `Código de área + número deben sumar 10 dígitos (ingresó ${d.length}). Ej.: 11 2345 6789 o 351 234 5678, sin el 15`;
  return null;
}

/** '+5491123456789' → '1123456789' (local part to edit). */
export const phoneLocal = (full) => (full ? String(full).replace(/^\+?549/, '') : '');

/** Display: +549 11 2345-6789 (groups the last 8 digits as 4-4). */
export function fmtPhone(full) {
  const l = phoneLocal(full);
  if (!l) return '—';
  return `${PHONE_PREFIX} ${l.slice(0, l.length - 8)} ${l.slice(-8, -4)}-${l.slice(-4)}`;
}
