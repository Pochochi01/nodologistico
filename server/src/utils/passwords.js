import bcrypt from 'bcryptjs';
import { HttpError } from './http.js';

/** Costo de bcrypt. Los hashes previos (costo 10) siguen validando; el nuevo costo aplica al cambiar la contraseña. */
const COST = Number(process.env.BCRYPT_COST || 12);

/** Política mínima: 8+ caracteres, al menos una letra y un número, y no igual al email. */
export function assertPasswordPolicy(password, email) {
  const p = String(password || '');
  if (p.length < 8 || p.length > 128) throw new HttpError(400, 'La contraseña debe tener entre 8 y 128 caracteres');
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) throw new HttpError(400, 'La contraseña debe incluir letras y números');
  if (email && p.toLowerCase() === String(email).toLowerCase()) throw new HttpError(400, 'La contraseña no puede ser igual al email');
}

export const hashPassword = (password) => bcrypt.hash(String(password), COST);
export const verifyPassword = (password, hash) => bcrypt.compare(String(password), hash);
