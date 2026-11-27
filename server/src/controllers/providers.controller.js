import { query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { audit, auditChange } from '../services/audit.js';
import { normalizePhone } from '../utils/phone.js';

const FIELDS = ['razon_social', 'cuit', 'contacto', 'telefono'];
const ESTADOS = ['ACTIVO', 'INACTIVO'];

/**
 * List. ?activos=1 → only ACTIVO (selectors for new operations, e.g. Reception).
 * Without the filter it includes the inactive ones (provider management). The ones deleted with the previous
 * logical delete (deleted_at) are still not shown.
 */
export async function list(req, res) {
  const onlyActive = req.query.activos === '1';
  res.json(await query(
    `SELECT id, complex_id, razon_social, cuit, contacto, telefono, estado, pendiente_datos
       FROM providers WHERE complex_id = ? AND deleted_at IS NULL ${onlyActive ? "AND estado = 'ACTIVO'" : ''}
      ORDER BY estado = 'ACTIVO' DESC, razon_social`, [req.complexId]));
}

const bodyOf = (b) => ({
  razon_social: String(b.razon_social).trim(),
  cuit: String(b.cuit).trim(),
  contacto: b.contacto ? String(b.contacto).trim() : null,
  telefono: normalizePhone(b.telefono),
});

export async function create(req, res) {
  requireFields(req.body, ['razon_social', 'cuit']);
  const b = bodyOf(req.body);
  const [dead] = await query('SELECT id FROM providers WHERE complex_id = ? AND cuit = ? AND deleted_at IS NOT NULL', [req.complexId, b.cuit]);
  if (dead) throw new HttpError(409, 'Existe un proveedor dado de baja con ese CUIT');
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query('INSERT INTO providers (complex_id, razon_social, cuit, contacto, telefono) VALUES (?,?,?,?,?)',
      [req.complexId, b.razon_social, b.cuit, b.contacto, b.telefono]);
    await audit(conn, req, { entidad: 'provider', entidadId: r.insertId, accion: 'CREACION', valorNuevo: b });
    return r.insertId;
  });
  res.status(201).json({ id });
}

export async function update(req, res) {
  requireFields(req.body, ['razon_social', 'cuit']);
  const b = bodyOf(req.body);
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM providers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Proveedor no encontrado');
    // Completar el CUIT de un proveedor creado por importación lo saca de "pendiente de completar"
    const after = { ...b, pendiente_datos: 0 };
    await conn.query('UPDATE providers SET razon_social = ?, cuit = ?, contacto = ?, telefono = ?, pendiente_datos = 0 WHERE id = ?',
      [after.razon_social, after.cuit, after.contacto, after.telefono, before.id]);
    await auditChange(conn, req, { entidad: 'provider', entidadId: before.id, before, after, fields: [...FIELDS, 'pendiente_datos'] });
  });
  res.json({ ok: true });
}

/** PATCH /providers/:id/status { estado: 'ACTIVO' | 'INACTIVO' } — deactivate / reactivate (no physical deletion). */
export async function setStatus(req, res) {
  const estado = String(req.body?.estado || '').toUpperCase();
  if (!ESTADOS.includes(estado)) throw new HttpError(400, 'Estado inválido (ACTIVO o INACTIVO)');
  await withTransaction(async (conn) => {
    const [[p]] = await conn.query('SELECT id, estado FROM providers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!p) throw new HttpError(404, 'Proveedor no encontrado');
    if (p.estado === estado) return;
    await conn.query('UPDATE providers SET estado = ? WHERE id = ?', [estado, p.id]);
    await audit(conn, req, { entidad: 'provider', entidadId: p.id, accion: estado === 'ACTIVO' ? 'REACTIVACION' : 'INACTIVACION', estadoAnterior: p.estado, estadoNuevo: estado });
  });
  res.json({ ok: true, estado });
}

/** Baja lógica (compatibilidad con la API anterior): el proveedor conserva sus recepciones históricas. */
export async function remove(req, res) {
  await withTransaction(async (conn) => {
    const [r] = await conn.query('UPDATE providers SET deleted_at = NOW() WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [req.params.id, req.complexId]);
    if (!r.affectedRows) throw new HttpError(404, 'Proveedor no encontrado');
    await audit(conn, req, { entidad: 'provider', entidadId: Number(req.params.id), accion: 'BAJA' });
  });
  res.json({ ok: true });
}

/**
 * DELETE /providers/:id/permanent { confirmar: '<razón social>' } — irreversible physical deletion.
 * Referential integrity:
 *   - receptions (purchase history, FK RESTRICT) → cannot be deleted: 409 suggesting "Mark as inactive".
 *   - product_providers (product ⇄ provider links, they are not history) → deleted together.
 * The full record is kept in audit_log (immutable) before deleting it.
 */
export async function purge(req, res) {
  const out = await withTransaction(async (conn) => {
    const [[p]] = await conn.query('SELECT * FROM providers WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!p) throw new HttpError(404, 'Proveedor no encontrado');
    if (String(req.body?.confirmar || '').trim() !== p.razon_social) {
      throw new HttpError(400, 'Para eliminar definitivamente escriba la razón social exacta del proveedor');
    }
    const [[{ recepciones }]] = await conn.query('SELECT COUNT(*) AS recepciones FROM receptions WHERE provider_id = ?', [p.id]);
    if (recepciones > 0) {
      throw new HttpError(409, `No se puede eliminar: el proveedor tiene ${recepciones} recepción${recepciones === 1 ? '' : 'es'} registrada${recepciones === 1 ? '' : 's'} en el historial. Márquelo como inactivo.`, { recepciones });
    }
    const [links] = await conn.query('DELETE FROM product_providers WHERE provider_id = ?', [p.id]);
    try {
      await conn.query('DELETE FROM providers WHERE id = ?', [p.id]);
    } catch (e) {
      if (e.code === 'ER_ROW_IS_REFERENCED_2') throw new HttpError(409, 'No se puede eliminar: el proveedor está referenciado por otros registros. Márquelo como inactivo.');
      throw e;
    }
    await audit(conn, req, { entidad: 'provider', entidadId: p.id, accion: 'ELIMINACION_DEFINITIVA', valorAnterior: p,
      detalle: { relaciones_producto_eliminadas: links.affectedRows } });
    return { relaciones_producto: links.affectedRows };
  });
  res.json({ ok: true, ...out });
}
