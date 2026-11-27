import { HttpError } from './http.js';

/**
 * Argentine mobile phones: fixed +549 prefix + area code (without 0) + number (without 15) = 10 digits.
 * Mirror: client/src/utils/phone.js (same rules and messages).
 */
export const PHONE_PREFIX = '+549';

/** Local part as typed → digits only (spaces, dashes, parentheses and dots are ignored). */
export const phoneDigits = (s) => String(s ?? '').replace(/[\s\-().]/g, '');

/** Error message for the local part, or null if valid (empty = no phone). */
export function phoneError(local) {
  const d = phoneDigits(local);
  if (!d) return null;
  if (!/^\d+$/.test(d)) return 'El teléfono solo puede tener números';
  if (d.startsWith('0')) return 'Ingrese el código de área sin el 0 inicial';
  if (d.length !== 10) return `Código de área + número deben sumar 10 dígitos (ingresó ${d.length}). Ej.: 11 2345 6789 o 351 234 5678, sin el 15`;
  return null;
}

/**
 * Normalizes what is typed (local part, or the full number with the prefix) → '+549XXXXXXXXXX' | null.
 * Throws 400 with a clear message if the format is invalid.
 */
export function normalizePhone(input) {
  let local = phoneDigits(input);
  if (!local) return null;
  if (local.startsWith(PHONE_PREFIX)) local = local.slice(PHONE_PREFIX.length);
  else if (local.startsWith('549') && local.length === 13) local = local.slice(3);
  const err = phoneError(local);
  if (err) throw new HttpError(400, err);
  return PHONE_PREFIX + local;
}
