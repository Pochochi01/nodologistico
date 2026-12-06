import crypto from 'node:crypto';
import { pool } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { round2, validateItems } from '../utils/items.js';
import { can } from '../middleware/permissions.js';
import { resolveUnitPrice } from './pricing.js';
import { addToPos, recordMovements } from './stock.js';
import { assertAssigned } from './productScope.js';
import { LATEST_BY_SESSION, LEGACY_APPROVED, SETTLED } from './controls.js';

/**
 * Servicio POS (Módulos 10-14 y 16). Todas las funciones corren dentro de una transacción.
 * Reglas:
 *  - Toda venta/cobranza/devolución pasa por una SESIÓN DE CAJA abierta (arqueo).
 *  - Precios de lista finales (IVA incluido); el IVA se discrimina por alícuota. Descuento global prorrateado.
 *  - Stock del PV con bloqueo de filas (orden por product_id → sin deadlocks) y nunca negativo.
 *  - CONTADO: pagos ≥ total (el excedente solo en EFECTIVO, se devuelve como vuelto).
 *    PARCIAL / CUENTA_CORRIENTE: solo clientes REGISTRADOS con límite de crédito; generan movimientos en cuenta corriente.
 */

/** PV accesible: el usuario PUNTO_VENTA solo el suyo; el personal del complejo cualquiera del complejo. */
export async function assertPosScope(conn, req, posId) {
  if (req.user.rol === 'PUNTO_VENTA' && Number(posId) !== req.user.point_of_sale_id) throw new HttpError(404, 'Punto de venta no encontrado');
  const [[pos]] = await conn.query('SELECT * FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, req.complexId]);
  if (!pos) throw new HttpError(404, 'Punto de venta no encontrado');
  if (!pos.activo) throw new HttpError(422, 'El punto de venta está inactivo');
  return pos;
}

/** Caja + sesión abierta (bloquea la caja para numerar en exclusiva). */
export async function openSessionFor(conn, req, registerId) {
  const [[reg]] = await conn.query(
    `SELECT r.*, pos.complex_id FROM cash_registers r JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
      WHERE r.id = ? AND pos.complex_id = ? FOR UPDATE`, [registerId, req.complexId]);
  if (!reg) throw new HttpError(404, 'Caja no encontrada');
  const pos = await assertPosScope(conn, req, reg.point_of_sale_id);
  if (!reg.activo) throw new HttpError(422, 'La caja está inactiva');
  const [[session]] = await conn.query('SELECT * FROM cash_sessions WHERE register_id = ? AND cerrada_at IS NULL', [reg.id]);
  if (!session) throw new HttpError(409, `La caja ${reg.nombre} está cerrada: ábrala para operar`);
  return { reg, pos, session };
}

/** Saldo de cuenta corriente (positivo = el cliente debe). */
export async function customerBalance(conn, customerId, { lock = false } = {}) {
  if (lock) await conn.query('SELECT id FROM customers WHERE id = ? FOR UPDATE', [customerId]);
  const [[r]] = await conn.query('SELECT COALESCE(SUM(debe - haber), 0) AS saldo FROM customer_ledger WHERE customer_id = ?', [customerId]);
  return round2(r.saldo);
}

/** Cliente de la venta: registrado (customer_id) u ocasional (nombre + teléfono, requiere permiso ventas.rapida). */
async function resolveCustomer(conn, req, { customer_id: customerId, ocasional }) {
  if (customerId) {
    const [[c]] = await conn.query('SELECT * FROM customers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [customerId, req.complexId]);
    if (!c || !c.activo) throw new HttpError(404, 'Cliente no encontrado o inactivo');
    return c;
  }
  if (!can(req.user, 'ventas.rapida')) {
    throw new HttpError(422, 'Debe seleccionar un cliente registrado (buscar por DNI, nombre, teléfono o email)');
  }
  const nombre = String(ocasional?.nombre || '').trim();
  const telefono = String(ocasional?.telefono || '').replace(/[^\d+]/g, '');
  if (!nombre || telefono.length < 6) throw new HttpError(400, 'Venta rápida: indique nombre y teléfono válido del cliente');
  const [[existing]] = await conn.query(
    `SELECT * FROM customers WHERE complex_id = ? AND tipo = 'OCASIONAL' AND telefono = ? AND deleted_at IS NULL LIMIT 1`, [req.complexId, telefono]);
  if (existing) return existing;
  const [r] = await conn.query(`INSERT INTO customers (complex_id, tipo, nombre, telefono) VALUES (?, 'OCASIONAL', ?, ?)`, [req.complexId, nombre, telefono]);
  return { id: r.insertId, tipo: 'OCASIONAL', nombre, telefono, limite_credito: null };
}

async function channelFor(conn, pos) {
  if (pos.sales_channel_id) return pos.sales_channel_id;
  const [[ch]] = await conn.query(`SELECT id FROM sales_channels WHERE complex_id = ? AND codigo = 'MINORISTA'`, [pos.complex_id]);
  if (!ch) throw new HttpError(422, 'El complejo no tiene canal MINORISTA configurado');
  return ch.id;
}

/**
 * Calcula líneas, IVA discriminado y total. Sin efectos (sirve para cotizar).
 * El descuento global (IVA incluido) se prorratea sobre las líneas para discriminar el IVA correctamente.
 */
export async function priceSale(conn, { complexId, pos, rawItems, descuento = 0 }) {
  const items = await validateItems(conn, complexId, rawItems);
  await assertAssigned(conn, { posId: pos.id, complexId, productIds: items.map((i) => i.product_id) });
  const channelId = await channelFor(conn, pos);
  const [prods] = await conn.query('SELECT id, nombre_producto, sku, alicuota_iva FROM products WHERE id IN (?)', [items.map((i) => i.product_id)]);
  const byId = new Map(prods.map((p) => [p.id, p]));
  const lines = [];
  for (const it of items) {
    const { precioUnitario, precioLista } = await resolveUnitPrice(conn, { complexId, channelId, productId: it.product_id, cantidad: it.cantidad });
    const p = byId.get(it.product_id);
    lines.push({ ...it, nombre_producto: p.nombre_producto, sku: p.sku, alicuota_iva: Number(p.alicuota_iva),
      precio_lista: precioLista, precio_unitario: precioUnitario, total: round2(precioUnitario * it.cantidad) });
  }
  const bruto = round2(lines.reduce((a, l) => a + l.total, 0));
  const desc = round2(Number(descuento) || 0);
  if (desc < 0 || desc > bruto) throw new HttpError(400, 'El descuento debe estar entre 0 y el total');
  const total = round2(bruto - desc);
  const factor = bruto ? total / bruto : 0;
  let subtotal = 0;
  const iva = {};
  for (const l of lines) {
    const final = l.total * factor;
    const neto = final / (1 + l.alicuota_iva / 100);
    subtotal += neto;
    iva[l.alicuota_iva] = (iva[l.alicuota_iva] || 0) + (final - neto);
  }
  subtotal = round2(subtotal);
  return { lines, bruto, descuento: desc, total, subtotal, impuestos: round2(total - subtotal),
    iva: Object.entries(iva).map(([alicuota, monto]) => ({ alicuota: Number(alicuota), monto: round2(monto) })), channelId };
}

function normalizePayments(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((p) => ({ metodo: p.metodo, monto: round2(p.monto) })).filter((p) => p.monto !== 0).map((p) => {
    if (!['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'OTRO'].includes(p.metodo)) throw new HttpError(400, 'Método de pago inválido');
    if (!(p.monto > 0)) throw new HttpError(400, 'Los montos de pago deben ser positivos');
    return p;
  });
}

/** Registra una venta completa. body: { register_id, customer_id | ocasional, items, descuento, condicion, pagos, observaciones } */
export async function createSale(conn, req, body) {
  const condicion = body.condicion || 'CONTADO';
  if (!['CONTADO', 'PARCIAL', 'CUENTA_CORRIENTE'].includes(condicion)) throw new HttpError(400, 'Condición de venta inválida');
  const { reg, pos, session } = await openSessionFor(conn, req, Number(body.register_id));
  const customer = await resolveCustomer(conn, req, body);
  const priced = await priceSale(conn, { complexId: req.complexId, pos, rawItems: body.items, descuento: body.descuento });
  let pagos = normalizePayments(body.pagos);
  const pagado = round2(pagos.reduce((a, p) => a + p.monto, 0));
  let vuelto = 0;

  if (condicion === 'CONTADO') {
    if (pagado < priced.total) throw new HttpError(400, `Contado: faltan ${round2(priced.total - pagado)} para cubrir el total`);
    vuelto = round2(pagado - priced.total);
    if (vuelto > 0) {
      const ef = pagos.find((p) => p.metodo === 'EFECTIVO');
      if (!ef || ef.monto < vuelto) throw new HttpError(400, 'Solo el pago en efectivo puede superar el total (vuelto)');
      ef.monto = round2(ef.monto - vuelto);
      pagos = pagos.filter((p) => p.monto > 0);
    }
  } else {
    if (customer.tipo !== 'REGISTRADO') throw new HttpError(422, 'Pagos parciales y cuenta corriente requieren un cliente registrado');
    if (customer.limite_credito === null) throw new HttpError(422, 'El cliente no tiene cuenta corriente habilitada (sin límite de crédito)');
    if (condicion === 'PARCIAL' && !(pagado > 0 && pagado < priced.total)) throw new HttpError(400, 'Pago parcial: el pago debe ser mayor a 0 y menor al total');
    if (condicion === 'CUENTA_CORRIENTE' && pagado !== 0) throw new HttpError(400, 'Cuenta corriente: no se registran pagos en la venta');
    const saldo = await customerBalance(conn, customer.id, { lock: true });
    const nuevo = round2(saldo + priced.total - pagado);
    if (nuevo > Number(customer.limite_credito)) {
      throw new HttpError(422, `Supera el límite de crédito: saldo ${saldo}, quedaría en ${nuevo} (límite ${customer.limite_credito})`);
    }
  }

  // Stock del PV: bloqueo ordenado y validación de todas las líneas antes de descontar
  const ids = priced.lines.map((l) => l.product_id).sort((a, b) => a - b);
  const [stockRows] = await conn.query(
    'SELECT product_id, stock_actual FROM pos_stock WHERE point_of_sale_id = ? AND product_id IN (?) ORDER BY product_id FOR UPDATE', [pos.id, ids]);
  const stock = new Map(stockRows.map((r) => [r.product_id, r.stock_actual]));
  const faltan = priced.lines.filter((l) => (stock.get(l.product_id) || 0) < l.cantidad);
  if (faltan.length) {
    throw new HttpError(409, `Stock insuficiente en el punto de venta: ${faltan.map((l) => `${l.nombre_producto} (hay ${stock.get(l.product_id) || 0}, pide ${l.cantidad})`).join('; ')}`);
  }
  for (const l of priced.lines) {
    const [r] = await conn.query('UPDATE pos_stock SET stock_actual = stock_actual - ? WHERE point_of_sale_id = ? AND product_id = ? AND stock_actual >= ?',
      [l.cantidad, pos.id, l.product_id, l.cantidad]);
    if (!r.affectedRows) throw new HttpError(409, 'El stock cambió durante la operación, reintente');
  }

  // Numeración propia de la caja (atómica: la caja está bloqueada)
  const [num] = await conn.query('UPDATE cash_registers SET ultimo_numero = LAST_INSERT_ID(ultimo_numero + 1) WHERE id = ?', [reg.id]);
  const seq = num.insertId;
  const numero = `${pos.codigo}-${reg.codigo}-${String(seq).padStart(8, '0')}`;

  const [s] = await conn.query(
    `INSERT INTO sales (complex_id, point_of_sale_id, register_id, session_id, numero_seq, numero, customer_id, user_id, condicion,
                        subtotal, impuestos, descuento, total, observaciones)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [req.complexId, pos.id, reg.id, session.id, seq, numero, customer.id, req.user.id, condicion,
      priced.subtotal, priced.impuestos, priced.descuento, priced.total, body.observaciones ? String(body.observaciones).slice(0, 255) : null]);
  const saleId = s.insertId;
  await conn.query('INSERT INTO sale_items (sale_id, product_id, cantidad, precio_unitario, alicuota_iva, total) VALUES ?',
    [priced.lines.map((l) => [saleId, l.product_id, l.cantidad, l.precio_unitario, l.alicuota_iva, l.total])]);
  const paymentIds = [];
  for (const p of pagos) {
    const [pr] = await conn.query(
      `INSERT INTO payments (complex_id, session_id, customer_id, sale_id, metodo, monto, concepto, user_id) VALUES (?,?,?,?,?,?, 'VENTA', ?)`,
      [req.complexId, session.id, customer.id, saleId, p.metodo, p.monto, req.user.id]);
    paymentIds.push({ id: pr.insertId, monto: p.monto });
  }
  if (condicion !== 'CONTADO') {
    const rows = [[customer.id, 'VENTA', priced.total, 0, saleId, null, `Venta ${numero}`, req.user.id]];
    for (const p of paymentIds) rows.push([customer.id, 'PAGO', 0, p.monto, saleId, p.id, `Pago a cuenta venta ${numero}`, req.user.id]);
    await conn.query('INSERT INTO customer_ledger (customer_id, tipo, debe, haber, sale_id, payment_id, descripcion, user_id) VALUES ?', [rows]);
  }
  await recordMovements(conn, { complexId: req.complexId, userId: req.user.id }, priced.lines.map((l) => ({
    tipo: 'EGRESO', product_id: l.product_id, point_of_sale_id: pos.id, cantidad: -l.cantidad, sale_id: saleId, observacion: `Venta ${numero}`,
  })));
  return { id: saleId, numero, total: priced.total, pagado: round2(pagado - vuelto), vuelto, saldo_venta: round2(priced.total - (pagado - vuelto)),
    customer_id: customer.id, point_of_sale_id: pos.id, priced };
}

// --------------------------------------------------------------- Códigos de autorización

const hashCode = (complexId, code) => crypto.createHash('sha256').update(`${process.env.JWT_SECRET}:${complexId}:${code}`).digest('hex');

export async function generateAuthCode(conn, req, { motivo }) {
  const [[cfg]] = await conn.query('SELECT auth_code_minutos FROM complexes WHERE id = ?', [req.complexId]);
  await conn.query(`UPDATE authorization_codes SET estado = 'EXPIRADO' WHERE complex_id = ? AND estado = 'VIGENTE' AND fecha_expiracion <= NOW()`, [req.complexId]);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    try {
      const [r] = await conn.query(
        `INSERT INTO authorization_codes (complex_id, codigo_hash, usuario_generador, fecha_expiracion, motivo)
         VALUES (?,?,?, NOW() + INTERVAL ? MINUTE, ?)`,
        [req.complexId, hashCode(req.complexId, code), req.user.id, cfg.auth_code_minutos, motivo ? String(motivo).slice(0, 255) : null]);
      const [[row]] = await conn.query('SELECT fecha_expiracion FROM authorization_codes WHERE id = ?', [r.insertId]);
      return { id: r.insertId, codigo: code, fecha_expiracion: row.fecha_expiracion, minutos: cfg.auth_code_minutos };
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e; // colisión con un código histórico: se genera otro
    }
  }
  throw new HttpError(500, 'No se pudo generar un código único');
}

/** Consume un código: vigente, no vencido, un solo uso. */
export async function consumeAuthCode(conn, req, { codigo, saleId }) {
  const code = String(codigo || '').trim();
  if (!/^\d{6}$/.test(code)) throw new HttpError(403, 'Código de autorización inválido');
  const hash = hashCode(req.complexId, code);
  // 1) Lectura sin bloqueo: si venció, se marca por fuera de la transacción (el 403 la revierte, el vencimiento debe quedar)
  const [[peek]] = await pool.query(
    'SELECT id, estado, fecha_expiracion <= NOW() AS vencido FROM authorization_codes WHERE complex_id = ? AND codigo_hash = ?', [req.complexId, hash]);
  if (!peek || peek.estado !== 'VIGENTE') throw new HttpError(403, peek?.estado === 'USADO' ? 'El código ya fue utilizado' : 'Código de autorización inválido');
  if (peek.vencido) {
    await pool.query(`UPDATE authorization_codes SET estado = 'EXPIRADO' WHERE id = ? AND estado = 'VIGENTE'`, [peek.id]);
    throw new HttpError(403, 'El código de autorización expiró');
  }
  // 2) Bloqueo y re-verificación: evita que dos anulaciones simultáneas usen el mismo código
  const [[row]] = await conn.query(
    `SELECT * FROM authorization_codes WHERE id = ? AND estado = 'VIGENTE' AND fecha_expiracion > NOW() FOR UPDATE`, [peek.id]);
  if (!row) throw new HttpError(403, 'El código ya no está vigente');
  await conn.query(`UPDATE authorization_codes SET estado = 'USADO', usado_por = ?, usado_at = NOW(), sale_id = ? WHERE id = ?`, [req.user.id, saleId, row.id]);
  return row;
}

// --------------------------------------------------------------- Anulación

export const VOID_BLOCKED_MESSAGE = 'La venta ya fue auditada y aprobada. No puede ser anulada.';

/**
 * Business rule: a sale can no longer be voided once Control Operativo audited and approved it.
 * A sale is AUDITED/APPROVED (closed for changes) when its cash session is SETTLED: the latest FINAL review of the
 * closed session is APROBADO, or a legacy approved period (pre-016) covers its closing. The same definition is used
 * by the settlement figures of Control Operativo, so "rendida" and "no anulable" can never disagree.
 * Partial counts of an open session (arqueo) and OBSERVADO / RECHAZADO reviews do NOT block: the sale may still be corrected.
 * Returns null when it can be voided, or { motivo, resultado, fecha_revision, revision_id }.
 */
export async function saleVoidLock(db, saleId) {
  const [[r]] = await db.query(
    `SELECT ls.id AS revision_id, ls.resultado, ls.fecha_revision, la.hasta AS periodo_aprobado, ${SETTLED} AS bloqueada
       FROM sales s JOIN cash_sessions cs ON cs.id = s.session_id
       LEFT JOIN ${LATEST_BY_SESSION} ls ON ls.cash_session_id = cs.id
       LEFT JOIN ${LEGACY_APPROVED} la ON la.point_of_sale_id = s.point_of_sale_id
      WHERE s.id = ?`, [saleId]);
  if (!r || !Number(r.bloqueada)) return null;
  const legacy = !(r.resultado === 'APROBADO');
  return {
    motivo: legacy ? `Período rendido y aprobado hasta ${r.periodo_aprobado}` : 'Caja auditada y aprobada en Control Operativo',
    resultado: 'APROBADO', revision_id: legacy ? null : r.revision_id, fecha_revision: legacy ? null : r.fecha_revision,
  };
}

/**
 * Anulación total o parcial. Solo con permiso ventas.anular (administrador) o con código de autorización.
 * Devuelve el stock al PV. Dinero: CONTADO → devolución en efectivo en una caja abierta del PV;
 * PARCIAL / CUENTA_CORRIENTE → nota de crédito en la cuenta corriente.
 */
export async function voidSale(conn, req, saleId, body) {
  const motivo = String(body.motivo || '').trim();
  if (!motivo) throw new HttpError(400, 'Indique el motivo de la anulación');
  const [[sale]] = await conn.query('SELECT * FROM sales WHERE id = ? AND complex_id = ? FOR UPDATE', [saleId, req.complexId]);
  if (!sale) throw new HttpError(404, 'Venta no encontrada');
  await assertPosScope(conn, req, sale.point_of_sale_id);
  if (sale.estado === 'ANULADA') throw new HttpError(409, 'La venta ya está anulada');
  // Checked after locking the sale row and before any change (also covers the authorization-code path)
  const lock = await saleVoidLock(conn, sale.id);
  if (lock) {
    const e = new HttpError(409, VOID_BLOCKED_MESSAGE);
    e.voidBlocked = { sale, lock };
    throw e;
  }

  let code = null;
  if (!can(req.user, 'ventas.anular')) {
    if (!body.codigo) throw new HttpError(403, 'Se requiere un código de autorización del administrador');
    code = await consumeAuthCode(conn, req, { codigo: body.codigo, saleId });
  }

  const [items] = await conn.query(
    `SELECT si.*, p.nombre_producto FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id = ? FOR UPDATE`, [saleId]);
  const req2 = new Map((body.items || []).map((i) => [Number(i.product_id), Number(i.cantidad)]));
  const lines = items.map((i) => {
    const restante = i.cantidad - i.cantidad_anulada;
    const q = body.items ? (req2.get(i.product_id) || 0) : restante;
    if (!Number.isInteger(q) || q < 0 || q > restante) throw new HttpError(400, `${i.nombre_producto}: se pueden anular hasta ${restante}`);
    return { ...i, anular: q };
  }).filter((l) => l.anular > 0);
  for (const pid of req2.keys()) if (!items.some((i) => i.product_id === pid)) throw new HttpError(400, `El producto ${pid} no está en la venta`);
  if (!lines.length) throw new HttpError(400, 'No hay cantidades para anular');

  const bruto = items.reduce((a, i) => a + Number(i.total), 0);
  const factor = bruto ? Number(sale.total) / bruto : 0;
  const monto = round2(lines.reduce((a, l) => a + l.precio_unitario * l.anular, 0) * factor);

  for (const l of lines) {
    await conn.query('UPDATE sale_items SET cantidad_anulada = cantidad_anulada + ? WHERE id = ?', [l.anular, l.id]);
    await addToPos(conn, { posId: sale.point_of_sale_id, productId: l.product_id, cantidad: l.anular });
  }
  await recordMovements(conn, { complexId: req.complexId, userId: req.user.id }, lines.map((l) => ({
    tipo: 'INGRESO', product_id: l.product_id, point_of_sale_id: sale.point_of_sale_id, cantidad: l.anular, sale_id: sale.id,
    observacion: `Anulación venta ${sale.numero}`,
  })));

  let devolucion = 0;
  if (sale.condicion === 'CONTADO') {
    const registerId = Number(body.register_id) || sale.register_id;
    const { session, reg } = await openSessionFor(conn, req, registerId);
    if (reg.point_of_sale_id !== sale.point_of_sale_id) throw new HttpError(422, 'La devolución debe hacerse en una caja del mismo punto de venta');
    await conn.query(
      `INSERT INTO payments (complex_id, session_id, customer_id, sale_id, metodo, monto, concepto, user_id) VALUES (?,?,?,?, 'EFECTIVO', ?, 'DEVOLUCION', ?)`,
      [req.complexId, session.id, sale.customer_id, sale.id, -monto, req.user.id]);
    devolucion = monto;
  } else {
    await conn.query(
      `INSERT INTO customer_ledger (customer_id, tipo, debe, haber, sale_id, descripcion, user_id) VALUES (?, 'NOTA_CREDITO', 0, ?, ?, ?, ?)`,
      [sale.customer_id, monto, sale.id, `Nota de crédito por anulación${lines.length < items.length || lines.some((l) => l.anular < l.cantidad - l.cantidad_anulada) ? ' parcial' : ''} de ${sale.numero}`, req.user.id]);
  }
  const [[left]] = await conn.query('SELECT SUM(cantidad - cantidad_anulada) AS r FROM sale_items WHERE sale_id = ?', [sale.id]);
  const estado = Number(left.r) === 0 ? 'ANULADA' : 'ANULADA_PARCIAL';
  await conn.query('UPDATE sales SET estado = ? WHERE id = ?', [estado, sale.id]);
  return { sale, estado, monto, devolucion, notaCredito: devolucion ? 0 : monto, codeId: code?.id ?? null, lines };
}
