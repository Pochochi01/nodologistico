import { query, withTransaction } from '../config/db.js';
import { invalidate } from '../services/cache.js';
import { HttpError, requireFields } from '../utils/http.js';
import { audit, auditChange } from '../services/audit.js';
import { generateTasks } from '../services/locationReplenishment.js';
import { applySearch } from '../utils/search.js';

/**
 * Racks y ubicaciones (pasillo-módulo-nivel-posición). El estado DISPONIBLE/OCUPADA se deriva del stock;
 * BLOQUEADA/MANTENIMIENTO es operativo (manual). Las ubicaciones bloqueadas no participan del picking.
 */
const STATE_SQL = `CASE WHEN sl.estado_operativo <> 'HABILITADA' THEN sl.estado_operativo
                        WHEN COALESCE(oc.ocupado, 0) > 0 THEN 'OCUPADA' ELSE 'DISPONIBLE' END`;
const OCCUPANCY_JOIN = `LEFT JOIN (SELECT location_id, SUM(cantidad) AS ocupado, COUNT(DISTINCT batch_id) AS lotes
                                     FROM batch_locations WHERE deleted_at IS NULL AND cantidad > 0 GROUP BY location_id) oc
                               ON oc.location_id = sl.id`;
const PASILLO_RE = /^[A-Z]{1,4}$/;

const normInt = (v, { min = 0, max = 9999, field }) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${field} debe ser un entero entre ${min} y ${max}`);
  return n;
};
const optPos = (v, field) => (v === '' || v === null || v === undefined ? null : normInt(v, { min: 0, max: 1e9, field }));

/** Listado con ocupación derivada. Filtros: ?pasillo ?estado ?q ?incluir_inactivas=1 */
export async function list(req, res) {
  const where = ['sl.complex_id = ?', 'sl.deleted_at IS NULL'];
  const params = [req.complexId];
  const q = req.query;
  if (q.incluir_inactivas !== '1') where.push('sl.activo = 1');
  if (q.pasillo) { where.push('sl.pasillo = ?'); params.push(String(q.pasillo).toUpperCase()); }
  const s = applySearch(where, params, q.q, ['sl.codigo', 'sl.descripcion', 'sp.nombre_producto']);
  const having = q.estado ? 'HAVING estado = ?' : '';
  if (q.estado) params.push(String(q.estado).toUpperCase());
  res.json(await query(
    `SELECT sl.id, sl.codigo, sl.pasillo, sl.modulo, sl.nivel, sl.posicion, sl.descripcion, sl.capacidad, sl.peso_maximo,
            sl.estado_operativo, sl.activo, sl.stock_minimo, sl.stock_maximo, sl.product_id, sp.nombre_producto AS producto_slot,
            COALESCE(oc.ocupado, 0) AS ocupado, COALESCE(oc.lotes, 0) AS lotes,
            ${STATE_SQL} AS estado
       FROM storage_locations sl ${OCCUPANCY_JOIN}
       LEFT JOIN products sp ON sp.id = sl.product_id
      WHERE ${where.join(' AND ')}
      ${having}
      ORDER BY ${s.orderBy}sl.pasillo, sl.modulo, sl.nivel, sl.posicion
      LIMIT 5000`,
    [...params, ...s.orderParams],
  ));
}

/** Resumen por pasillo para el mapa de racks y el dashboard. */
export async function summary(req, res) {
  res.json(await query(
    `SELECT sl.pasillo, COUNT(*) AS total,
            SUM(${STATE_SQL} = 'OCUPADA') AS ocupadas, SUM(${STATE_SQL} = 'DISPONIBLE') AS libres,
            SUM(sl.estado_operativo = 'BLOQUEADA') AS bloqueadas, SUM(sl.estado_operativo = 'MANTENIMIENTO') AS mantenimiento
       FROM storage_locations sl ${OCCUPANCY_JOIN}
      WHERE sl.complex_id = ? AND sl.deleted_at IS NULL AND sl.activo = 1
      GROUP BY sl.pasillo ORDER BY sl.pasillo`, [req.complexId]));
}

/**
 * Alta individual o generación en grilla.
 *  - Individual: { pasillo, modulo, nivel, posicion, descripcion?, capacidad?, peso_maximo? }
 *  - Grilla:     { pasillo, modulos:[desde,hasta], niveles:[desde,hasta], posiciones:[desde,hasta], capacidad?, peso_maximo? }
 * Las combinaciones ya existentes se omiten (idempotente). Límite 2000 por operación.
 */
export async function create(req, res) {
  requireFields(req.body, ['pasillo']);
  const b = req.body;
  const pasillo = String(b.pasillo).trim().toUpperCase();
  if (!PASILLO_RE.test(pasillo)) throw new HttpError(400, 'El pasillo debe ser de 1 a 4 letras (A, B, AA…)');
  const capacidad = optPos(b.capacidad, 'Capacidad');
  const peso = b.peso_maximo === '' || b.peso_maximo == null ? null : Number(b.peso_maximo);
  if (peso !== null && !(peso >= 0)) throw new HttpError(400, 'Peso máximo inválido');

  const range = (r, field) => {
    const [from, to] = Array.isArray(r) ? r : [r, r];
    const a = normInt(from, { min: 1, max: 99, field });
    const z = normInt(to, { min: 1, max: 99, field });
    if (z < a) throw new HttpError(400, `${field}: el rango es inválido`);
    return [a, z];
  };
  const [m1, m2] = range(b.modulos ?? b.modulo, 'Módulo');
  const [n1, n2] = range(b.niveles ?? b.nivel, 'Nivel');
  const [p1, p2] = range(b.posiciones ?? b.posicion, 'Posición');
  const rows = [];
  for (let m = m1; m <= m2; m++) for (let n = n1; n <= n2; n++) for (let p = p1; p <= p2; p++) {
    rows.push([req.complexId, pasillo, m, n, p, b.descripcion || null, capacidad, peso]);
  }
  if (rows.length > 2000) throw new HttpError(400, `La grilla genera ${rows.length} ubicaciones (máximo 2000 por operación)`);

  const creadas = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      `INSERT IGNORE INTO storage_locations (complex_id, pasillo, modulo, nivel, posicion, descripcion, capacidad, peso_maximo) VALUES ?`, [rows]);
    await audit(conn, req, { entidad: 'storage_location', entidadId: r.insertId || 0, accion: 'CREACION',
      valorNuevo: { pasillo, modulos: [m1, m2], niveles: [n1, n2], posiciones: [p1, p2], capacidad, peso_maximo: peso }, detalle: { creadas: r.affectedRows } });
    return r.affectedRows;
  });
  invalidate(`complex:${req.complexId}:`);
  res.status(201).json({ creadas, omitidas: rows.length - creadas });
}

/** Edición: descripción, capacidad, peso, estado operativo, activo, mín/máx. Pasillo/módulo/nivel/posición son la identidad: no editables. */
export async function update(req, res) {
  const b = req.body;
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM storage_locations WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Ubicación no encontrada');
    const after = {
      descripcion: b.descripcion !== undefined ? (b.descripcion || null) : before.descripcion,
      capacidad: b.capacidad !== undefined ? optPos(b.capacidad, 'Capacidad') : before.capacidad,
      peso_maximo: b.peso_maximo !== undefined ? (b.peso_maximo === '' || b.peso_maximo === null ? null : Number(b.peso_maximo)) : before.peso_maximo,
      estado_operativo: b.estado_operativo ?? before.estado_operativo,
      activo: b.activo !== undefined ? Number(Boolean(b.activo)) : before.activo,
      stock_minimo: b.stock_minimo !== undefined ? optPos(b.stock_minimo, 'Stock mínimo') : before.stock_minimo,
      stock_maximo: b.stock_maximo !== undefined ? optPos(b.stock_maximo, 'Stock máximo') : before.stock_maximo,
      product_id: b.product_id !== undefined ? (b.product_id ? Number(b.product_id) : null) : before.product_id,
    };
    if (after.product_id) {
      const [[p]] = await conn.query('SELECT id FROM products WHERE id = ? AND complex_id = ?', [after.product_id, req.complexId]);
      if (!p) throw new HttpError(404, 'Producto inválido');
    }
    if ((after.stock_minimo !== null || after.stock_maximo !== null) && !after.product_id) {
      throw new HttpError(400, 'Para definir mínimo/máximo la ubicación debe tener un producto asignado (slot de picking)');
    }
    if (after.stock_minimo !== null && after.stock_maximo !== null && after.stock_maximo < after.stock_minimo) {
      throw new HttpError(400, 'El máximo no puede ser menor al mínimo');
    }
    if (after.stock_maximo !== null && after.capacidad !== null && after.stock_maximo > after.capacidad) {
      throw new HttpError(400, 'El máximo no puede superar la capacidad de la ubicación');
    }
    if (!['HABILITADA', 'BLOQUEADA', 'MANTENIMIENTO'].includes(after.estado_operativo)) throw new HttpError(400, 'Estado inválido');
    if (after.peso_maximo !== null && !(after.peso_maximo >= 0)) throw new HttpError(400, 'Peso máximo inválido');
    const [[occ]] = await conn.query('SELECT COALESCE(SUM(cantidad),0) AS ocupado FROM batch_locations WHERE location_id = ? AND deleted_at IS NULL', [before.id]);
    if (after.capacidad !== null && Number(occ.ocupado) > after.capacidad) {
      throw new HttpError(409, `La ubicación tiene ${occ.ocupado} unidades: la capacidad no puede ser menor`);
    }
    if (!after.activo && Number(occ.ocupado) > 0) throw new HttpError(409, 'No se puede desactivar una ubicación con stock; reubíquelo primero');
    await conn.query(
      `UPDATE storage_locations SET descripcion = ?, capacidad = ?, peso_maximo = ?, estado_operativo = ?, activo = ?, stock_minimo = ?, stock_maximo = ?, product_id = ?
        WHERE id = ?`,
      [after.descripcion, after.capacidad, after.peso_maximo, after.estado_operativo, after.activo, after.stock_minimo, after.stock_maximo, after.product_id, before.id]);
    await auditChange(conn, req, { entidad: 'storage_location', entidadId: before.id, before, after });
    // Si quedó configurada como slot y ya está bajo mínimo, la tarea se genera en el acto
    await generateTasks(conn, { complexId: req.complexId, userId: req.user.id, locationIds: [before.id] });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

/** Baja lógica (soft delete). Solo sin stock; conserva el historial de movimientos. */
export async function remove(req, res) {
  await withTransaction(async (conn) => {
    const [[loc]] = await conn.query('SELECT id, codigo FROM storage_locations WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!loc) throw new HttpError(404, 'Ubicación no encontrada');
    const [[occ]] = await conn.query('SELECT COALESCE(SUM(cantidad),0) AS ocupado FROM batch_locations WHERE location_id = ? AND deleted_at IS NULL', [loc.id]);
    if (Number(occ.ocupado) > 0) throw new HttpError(409, `La ubicación ${loc.codigo} tiene stock; reubíquelo antes de darla de baja`);
    await conn.query('UPDATE storage_locations SET deleted_at = NOW(), activo = 0 WHERE id = ?', [loc.id]);
    await conn.query('UPDATE batch_locations SET deleted_at = NOW() WHERE location_id = ? AND deleted_at IS NULL', [loc.id]);
    await audit(conn, req, { entidad: 'storage_location', entidadId: loc.id, accion: 'BAJA', valorAnterior: { codigo: loc.codigo } });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

/** Contenido de una ubicación (lotes y cantidades). */
export async function contents(req, res) {
  const [loc] = await query(`SELECT sl.*, ${STATE_SQL} AS estado, sp.nombre_producto AS producto_slot FROM storage_locations sl ${OCCUPANCY_JOIN}
       LEFT JOIN products sp ON sp.id = sl.product_id WHERE sl.id = ? AND sl.complex_id = ?`,
    [req.params.id, req.complexId]);
  if (!loc) throw new HttpError(404, 'Ubicación no encontrada');
  loc.contenido = await query(
    `SELECT bl.id, bl.cantidad, bl.cantidad_reservada, bl.fecha_ingreso, b.numero_lote, b.fecha_vencimiento, p.sku, p.nombre_producto
       FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN products p ON p.id = b.product_id
      WHERE bl.location_id = ? AND bl.deleted_at IS NULL AND bl.cantidad > 0 ORDER BY b.fecha_vencimiento`, [loc.id]);
  res.json(loc);
}
