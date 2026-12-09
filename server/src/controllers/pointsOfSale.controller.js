import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { audit } from '../services/audit.js';
import { OPEN_STATES } from './transfers.controller.js';
import { AVAILABLE_STOCK_SQL } from '../services/stock.js';
import { assignProducts, scopedPosId, unassignProducts } from '../services/productScope.js';
import { logEvent } from '../utils/logger.js';
import { depotAvailability as computeAvailability } from '../services/depotAvailability.js';

/** Un usuario PUNTO_VENTA solo accede a su propio PV. */
function resolvePosParam(req) {
  const id = Number(req.params.id);
  if (req.user.rol === 'PUNTO_VENTA' && id !== req.user.point_of_sale_id) throw new HttpError(404, 'Punto de venta no encontrado');
  return id;
}

async function ensurePos(id, complexId) {
  const [pos] = await query('SELECT id FROM points_of_sale WHERE id = ? AND complex_id = ?', [id, complexId]);
  if (!pos) throw new HttpError(404, 'Punto de venta no encontrado');
}

// ------------------------------------------------------------- CRUD PV

export async function list(req, res) {
  const where = req.user.rol === 'PUNTO_VENTA' ? 'AND pos.id = ?' : '';
  const params = req.user.rol === 'PUNTO_VENTA' ? [req.complexId, req.user.point_of_sale_id] : [req.complexId];
  res.json(await query(
    `SELECT pos.*,
            COALESCE(st.productos_bajo_minimo, 0) AS productos_bajo_minimo,
            COALESCE(tr.abiertas, 0) AS transferencias_abiertas,
            COALESCE(us.usuarios, 0) AS usuarios
       FROM points_of_sale pos
       LEFT JOIN (SELECT point_of_sale_id, SUM(stock_minimo IS NOT NULL AND stock_actual < stock_minimo) AS productos_bajo_minimo
                    FROM pos_stock GROUP BY point_of_sale_id) st ON st.point_of_sale_id = pos.id
       LEFT JOIN (SELECT point_of_sale_id, COUNT(*) AS abiertas FROM transfers WHERE estado IN (?) GROUP BY point_of_sale_id) tr ON tr.point_of_sale_id = pos.id
       LEFT JOIN (SELECT point_of_sale_id, COUNT(*) AS usuarios FROM users WHERE point_of_sale_id IS NOT NULL GROUP BY point_of_sale_id) us ON us.point_of_sale_id = pos.id
      WHERE pos.complex_id = ? ${where}
      ORDER BY pos.codigo`,
    [OPEN_STATES, ...params],
  ));
}

export async function create(req, res) {
  requireFields(req.body, ['codigo', 'nombre']);
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query('INSERT INTO points_of_sale (complex_id, codigo, nombre, direccion) VALUES (?,?,?,?)',
      [req.complexId, String(req.body.codigo).trim().toUpperCase(), req.body.nombre, req.body.direccion || null]);
    // Cada punto de venta nace con su caja (numeración propia) para operar el POS de inmediato
    await conn.query(`INSERT INTO cash_registers (point_of_sale_id, codigo, nombre) VALUES (?, 'C1', 'Caja 1')`, [r.insertId]);
    await audit(conn, req, { entidad: 'point_of_sale', entidadId: r.insertId, accion: 'CREACION', valorNuevo: { codigo: req.body.codigo, nombre: req.body.nombre } });
    return r.insertId;
  });
  res.status(201).json({ id });
}

export async function update(req, res) {
  requireFields(req.body, ['codigo', 'nombre']);
  const r = await query(
    'UPDATE points_of_sale SET codigo = ?, nombre = ?, direccion = ?, activo = COALESCE(?, activo) WHERE id = ? AND complex_id = ?',
    [String(req.body.codigo).trim().toUpperCase(), req.body.nombre, req.body.direccion || null,
      req.body.activo === undefined ? null : Number(Boolean(req.body.activo)), req.params.id, req.complexId],
  );
  if (!r.affectedRows) throw new HttpError(404, 'Punto de venta no encontrado');
  res.json({ ok: true });
}

// ------------------------------------------------------------- Stock del PV

/** Stock del PV para todos los productos activos (incluye los que aún no tienen fila en pos_stock). */
export async function stock(req, res) {
  const id = resolvePosParam(req);
  await ensurePos(id, req.complexId);
  // PUNTO_VENTA: only its assigned products. Depot: the whole catalog with the `asignado` flag
  // (to manage assignments and to send new products, which get assigned on dispatch).
  // ?asignados=1 limits the depot view to the assigned products too.
  const onlyAssigned = Boolean(scopedPosId(req.user)) || req.query.asignados === '1';
  const rows = await query(
    `SELECT p.id AS product_id, p.sku, p.nombre_producto, p.unidad_medida, p.category_id,
            COALESCE(ps.stock_actual, 0) AS stock_actual, ps.stock_minimo, ps.stock_optimo, ps.updated_at,
            COALESCE(ps.asignado, 0) AS asignado,
            COALESCE(dep.disponible, 0) AS disponible_deposito,
            (ps.stock_minimo IS NOT NULL AND COALESCE(ps.stock_actual,0) < ps.stock_minimo) AS bajo_minimo
       FROM products p
       ${onlyAssigned ? 'JOIN' : 'LEFT JOIN'} pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ?${onlyAssigned ? ' AND ps.asignado = 1' : ''}
       LEFT JOIN (${AVAILABLE_STOCK_SQL}) dep ON dep.product_id = p.id
      WHERE p.complex_id = ? AND p.activo = 1
      ORDER BY bajo_minimo DESC, p.nombre_producto`,
    [id, req.complexId],
  );
  res.json(rows);
}

/**
 * Define stock mínimo/óptimo (opcionales). body: { items: [{ product_id, stock_minimo, stock_optimo }] }
 * null en ambos = desactiva la reposición sugerida para ese producto. No modifica stock_actual.
 */
export async function setLevels(req, res) {
  const id = resolvePosParam(req);
  const items = req.body.items;
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'items requerido');
  const norm = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
  const rows = items.map((i) => {
    const min = norm(i.stock_minimo);
    const opt = norm(i.stock_optimo);
    for (const v of [min, opt]) if (v !== null && (!Number.isInteger(v) || v < 0)) throw new HttpError(400, 'Los niveles deben ser enteros ≥ 0');
    if (min !== null && opt !== null && opt < min) throw new HttpError(400, 'El stock óptimo no puede ser menor al mínimo');
    if (min !== null && opt === null) throw new HttpError(400, 'Defina también el stock óptimo');
    return [id, Number(i.product_id), 0, min, opt];
  });
  await withTransaction(async (conn) => {
    await ensurePos(id, req.complexId);
    const [valid] = await conn.query('SELECT id FROM products WHERE id IN (?) AND complex_id = ?', [rows.map((r) => r[1]), req.complexId]);
    if (valid.length !== new Set(rows.map((r) => r[1])).size) throw new HttpError(404, 'Producto inválido');
    await conn.query(
      `INSERT INTO pos_stock (point_of_sale_id, product_id, stock_actual, stock_minimo, stock_optimo) VALUES ?
       ON DUPLICATE KEY UPDATE stock_minimo = VALUES(stock_minimo), stock_optimo = VALUES(stock_optimo), asignado = 1`,
      [rows],
    );
    await audit(conn, req, { entidad: 'point_of_sale', entidadId: id, accion: 'NIVELES_STOCK',
      detalle: rows.map(([, product_id, , stock_minimo, stock_optimo]) => ({ product_id, stock_minimo, stock_optimo })) });
  });
  res.json({ ok: true, actualizados: rows.length });
}

/**
 * Assignment of products to a PV (what its users can see, request and sell).
 * body: { asignar?: number[] | 'todos', quitar?: number[] }
 *   - 'todos' assigns every active product of the complex.
 *   - Products with stock at the PV are not unassigned (reported in `con_stock`).
 * Idempotent; audited in audit_log (ASIGNACION_PRODUCTOS) with the ids and the counts.
 */
export async function setAssignments(req, res) {
  const id = resolvePosParam(req);
  const { asignar = [], quitar = [] } = req.body || {};
  const ids = (v) => {
    if (!Array.isArray(v)) throw new HttpError(400, 'asignar y quitar deben ser listas de productos');
    const out = v.map(Number);
    if (out.some((n) => !Number.isInteger(n) || n <= 0)) throw new HttpError(400, 'Producto inválido');
    if (out.length > 20000) throw new HttpError(400, 'Demasiados productos en una sola operación');
    return out;
  };
  const quitarIds = ids(quitar);
  const result = await withTransaction(async (conn) => {
    await ensurePos(id, req.complexId);
    let asignarIds;
    if (asignar === 'todos') {
      const [all] = await conn.query('SELECT id FROM products WHERE complex_id = ? AND activo = 1', [req.complexId]);
      asignarIds = all.map((r) => r.id);
    } else {
      asignarIds = ids(asignar);
      const all = [...new Set([...asignarIds, ...quitarIds])];
      if (all.length) {
        const [valid] = await conn.query('SELECT COUNT(*) AS n FROM products WHERE complex_id = ? AND id IN (?)', [req.complexId, all]);
        if (valid[0].n !== all.length) throw new HttpError(404, 'Producto inválido');
      }
    }
    if (!asignarIds.length && !quitarIds.length) throw new HttpError(400, 'Indique productos para asignar o quitar');
    const asignados = await assignProducts(conn, { posId: id, productIds: asignarIds });
    const { quitados, conStock } = await unassignProducts(conn, { posId: id, productIds: quitarIds.filter((x) => !asignarIds.includes(x)) });
    const out = { asignados, quitados, con_stock: conStock };
    await audit(conn, req, {
      entidad: 'point_of_sale', entidadId: id, accion: 'ASIGNACION_PRODUCTOS', valorNuevo: out,
      detalle: { deposito_id: req.complexId, asignar: asignar === 'todos' ? 'todos' : asignarIds.slice(0, 500), quitar: quitarIds.slice(0, 500) },
    });
    return out;
  });
  logEvent('info', 'Asignación de productos a PV', { user_id: req.user.id, point_of_sale_id: id, deposito_id: req.complexId, ...result, con_stock: result.con_stock.length });
  res.json(result);
}

/**
 * GET /points-of-sale/:id/depot-availability[?product_id=][&origen=deposito] — depot availability to build the PV order
 * (read-only: no batches, locations, movements or costs). PUNTO_VENTA: only its PV and its assigned products.
 * origen=deposito → the order catalog: active products WITH AVAILABLE STOCK IN THE DEPOT, assigned or not
 * (ordering one assigns it to the PV). It exposes the same fields; it does not open stock, POS or sales.
 * See services/depotAvailability.js for each figure.
 */
export async function depotAvailability(req, res) {
  const id = resolvePosParam(req);
  await ensurePos(id, req.complexId);
  const depotCatalog = req.query.origen === 'deposito';
  const onlyAssigned = !depotCatalog && (Boolean(scopedPosId(req.user)) || req.query.asignados === '1');
  const productIds = req.query.product_id ? [Number(req.query.product_id)] : null;
  // incluir_sin_stock=1: order forms also list products without depot stock (badge "Sin stock", not orderable: max 0)
  const onlyInStock = depotCatalog && req.query.incluir_sin_stock !== '1';
  res.json(await computeAvailability(pool, { complexId: req.complexId, posId: id, onlyAssigned, onlyInStock, productIds }));
}
