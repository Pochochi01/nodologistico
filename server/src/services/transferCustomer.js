import { HttpError } from '../utils/http.js';
import { cleanText } from '../utils/text.js';

/**
 * Customer of a PV order (migration 013). Optional; two exclusive modes:
 *   { tipo: 'REGISTRADO', customer_id }                                      → link with customers
 *   { tipo: 'MANUAL', nombre, telefono?, documento?, observaciones? }        → data only for that order
 *   null                                                                     → no customer (stock order)
 * No customer is created automatically. Single validation for create, draft edit and customer change.
 */

/** SQL expressions to SHOW the customer regardless of its origin (list, detail, print, search). */
export const CUSTOMER_NAME_SQL = 'COALESCE(cu.nombre, t.cliente_manual_nombre)';
export const CUSTOMER_JOIN_SQL = 'LEFT JOIN customers cu ON cu.id = t.customer_id';

const EMPTY = { customer_id: null, cliente_manual_nombre: null, cliente_manual_telefono: null, cliente_manual_documento: null, cliente_manual_observaciones: null };
export const CUSTOMER_COLUMNS = Object.keys(EMPTY);

/** Clean text with a limit; '' or only spaces → null. */
const txt = (v, max) => { const s = cleanText(v).slice(0, max); return s || null; };

/**
 * Validates and normalizes `cliente` from the body → values for the transfers columns.
 * Returns undefined if the body did not include `cliente` (in an edit: do not touch it).
 */
export async function parseCustomer(conn, complexId, cliente) {
  if (cliente === undefined) return undefined;
  if (cliente === null || cliente === '') return { ...EMPTY };
  const tipo = String(cliente.tipo || '').toUpperCase();
  if (tipo === 'REGISTRADO') {
    const id = Number(cliente.customer_id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Seleccione un cliente registrado');
    const [[c]] = await conn.query('SELECT id FROM customers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL AND activo = 1', [id, complexId]);
    if (!c) throw new HttpError(404, 'El cliente seleccionado no existe en este complejo');
    return { ...EMPTY, customer_id: id };
  }
  if (tipo === 'MANUAL') {
    const nombre = txt(cliente.nombre, 160);
    if (!nombre) throw new HttpError(400, 'Ingrese el nombre y apellido del cliente');
    const telefono = txt(cliente.telefono, 40);
    if (telefono && !/^\+?[\d\s\-()]{6,40}$/.test(telefono)) throw new HttpError(400, 'Teléfono del cliente inválido: use solo números (puede incluir +, espacios o guiones)');
    const documento = txt(cliente.documento, 20)?.replace(/[.\s]/g, '') || null;
    if (documento && !/^[A-Za-z0-9-]{5,20}$/.test(documento)) throw new HttpError(400, 'Documento del cliente inválido');
    return { ...EMPTY, cliente_manual_nombre: nombre, cliente_manual_telefono: telefono, cliente_manual_documento: documento,
      cliente_manual_observaciones: txt(cliente.observaciones, 500) };
  }
  throw new HttpError(400, 'Tipo de cliente inválido (REGISTRADO o MANUAL)');
}

/** Customer of the order, as it is shown (same shape for registered and manual). */
export function customerView(t) {
  if (t.customer_id) {
    return { tipo: 'REGISTRADO', customer_id: t.customer_id, nombre: t.cu_nombre, documento: t.cu_dni, telefono: t.cu_telefono,
      email: t.cu_email, direccion: t.cu_direccion, observaciones: null };
  }
  if (t.cliente_manual_nombre) {
    return { tipo: 'MANUAL', customer_id: null, nombre: t.cliente_manual_nombre, documento: t.cliente_manual_documento,
      telefono: t.cliente_manual_telefono, email: null, direccion: null, observaciones: t.cliente_manual_observaciones };
  }
  return null;
}
