import { pool } from '../config/db.js';
import { audit } from '../services/audit.js';
import { scopedPosId, unassignedIds } from '../services/productScope.js';
import { HttpError } from '../utils/http.js';
import { logEvent } from '../utils/logger.js';

/** Product ids referenced by the request: params, query string and body (product_id or items[].product_id). */
function referencedProductIds(req) {
  const out = [];
  const push = (v) => { if (v !== undefined && v !== null && v !== '') out.push(v); };
  push(req.params?.productId);
  push(req.query?.product_id);
  push(req.body?.product_id);
  if (Array.isArray(req.body?.items)) req.body.items.forEach((i) => push(i?.product_id));
  return out;
}

/**
 * Middleware: a PUNTO_VENTA user can only reference products assigned to its PV.
 * - Depot roles pass through untouched.
 * - Leaves req.productScope = { posId } (or null) for the controllers to filter their queries.
 * - If the request references an unassigned product → 403, audit_log (ACCESO_DENEGADO) and an
 *   operational log entry with user, PV, depot and products. Malformed ids count as unassigned.
 */
export async function canAccessAssignedProducts(req, _res, next) {
  try {
    const posId = scopedPosId(req.user);
    req.productScope = posId ? { posId } : null;
    if (!posId) return next();
    const raw = referencedProductIds(req);
    if (req.method === 'GET') {
      // Product lookup audit for the PV (operational log: high volume, not audit_log)
      logEvent('info', 'Consulta de productos (PV)', {
        user_id: req.user.id, point_of_sale_id: posId, deposito_id: req.complexId, ruta: `${req.baseUrl}${req.route?.path || req.path}`,
        product_id: req.query?.product_id ?? null, q: req.query?.q ? String(req.query.q).slice(0, 60) : null,
      });
    }
    if (!raw.length) return next();
    const invalid = raw.filter((v) => !Number.isInteger(Number(v)) || Number(v) <= 0);
    const missing = invalid.length ? invalid : await unassignedIds(pool, { posId, complexId: req.complexId, productIds: raw });
    if (!missing.length) return next();
    await denyProductAccess(req, missing);
    throw new HttpError(403, 'Producto no asignado a este punto de venta');
  } catch (e) { next(e); }
}

/** Records a denied access (outside the transaction: it must persist even if the operation fails). */
export async function denyProductAccess(req, productIds) {
  const detalle = {
    productos: productIds.slice(0, 50).map((v) => (Number.isInteger(Number(v)) ? Number(v) : String(v).slice(0, 40))),
    point_of_sale_id: req.user.point_of_sale_id, deposito_id: req.complexId, ruta: `${req.method} ${req.baseUrl}${req.route?.path || req.path}`,
  };
  await audit(pool, req, { entidad: 'product_access', entidadId: Number(productIds[0]) || 0, accion: 'ACCESO_DENEGADO', detalle });
  logEvent('warn', 'Acceso denegado a producto no asignado', { user_id: req.user.id, ...detalle });
}
