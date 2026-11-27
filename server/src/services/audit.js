/**
 * Auditoría inmutable (triggers en BD impiden UPDATE/DELETE de audit_log).
 * Se invoca dentro de la misma transacción que la operación auditada: si la operación
 * se revierte, el registro también.
 */
export async function audit(conn, req, {
  entidad, entidadId, accion, estadoAnterior = null, estadoNuevo = null, valorAnterior = null, valorNuevo = null, detalle = null,
}) {
  await conn.query(
    `INSERT INTO audit_log (complex_id, user_id, entidad, entidad_id, accion, estado_anterior, estado_nuevo,
                            valor_anterior, valor_nuevo, ip, detalle)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [req.complexId ?? req.user?.complex_id ?? null, req.user?.id ?? null, entidad, entidadId, accion,
      estadoAnterior, estadoNuevo,
      valorAnterior ? JSON.stringify(valorAnterior) : null, valorNuevo ? JSON.stringify(valorNuevo) : null,
      req.ip || null, detalle ? JSON.stringify(detalle) : null],
  );
}

/**
 * Audita una modificación guardando solo los campos que cambiaron (anterior → nuevo).
 * No registra nada si no hubo cambios.
 */
export async function auditChange(conn, req, { entidad, entidadId, accion = 'MODIFICACION', before, after, fields }) {
  const keys = fields || Object.keys(after);
  const prev = {};
  const next = {};
  for (const k of keys) {
    if (after[k] === undefined) continue;
    const a = before?.[k] ?? null;
    const b = after[k] ?? null;
    if (String(a) !== String(b)) { prev[k] = a; next[k] = b; }
  }
  if (!Object.keys(next).length) return false;
  await audit(conn, req, { entidad, entidadId, accion, valorAnterior: prev, valorNuevo: next });
  return true;
}

export async function listAudit(db, { entidad, entidadId }) {
  const [rows] = await db.query(
    `SELECT a.id, a.accion, a.estado_anterior, a.estado_nuevo, a.valor_anterior, a.valor_nuevo, a.ip, a.detalle, a.created_at,
            u.nombre AS usuario
       FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entidad = ? AND a.entidad_id = ? ORDER BY a.id`,
    [entidad, entidadId],
  );
  return rows;
}
