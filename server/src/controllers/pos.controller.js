import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { round2 } from '../utils/items.js';
import { audit, auditChange, listAudit } from '../services/audit.js';
import { emitEvent } from '../services/events.js';
import {
  assertPosScope, createSale, customerBalance, generateAuthCode, openSessionFor, priceSale, saleVoidLock, VOID_BLOCKED_MESSAGE, voidSale,
} from '../services/pos.js';
import { EFFECTIVE_PRICES_SQL } from '../services/pricing.js';
import { calculateCashBalance, sessionSummary, sessionTotal } from '../services/cashSession.js';
import { movementsBySession } from '../services/cashMovements.js';
import { applySearch } from '../utils/search.js';

const posFilter = (req, alias = 'pos') => (req.user.rol === 'PUNTO_VENTA' ? { sql: ` AND ${alias}.id = ?`, params: [req.user.point_of_sale_id] } : { sql: '', params: [] });
const emitSale = (req, payload) => emitEvent(req.complexId, { entity: 'sale', ...payload });

// ================================================================ CAJAS Y SESIONES

/** Cajas del PV (o todas las del complejo para el personal) con su sesión abierta y totales de la sesión. */
export async function listRegisters(req, res) {
  const f = posFilter(req);
  const params = [req.complexId, ...f.params];
  let extra = '';
  if (req.query.point_of_sale_id) { extra = ' AND pos.id = ?'; params.push(Number(req.query.point_of_sale_id)); }
  res.json(await query(
    `SELECT r.id, r.codigo, r.nombre, r.activo, r.ultimo_numero, r.point_of_sale_id, pos.codigo AS pos_codigo, pos.nombre AS punto_venta,
            s.id AS session_id, s.abierta_at, s.monto_inicial, u.nombre AS abierta_por,
            COALESCE(t.ventas, 0) AS ventas_sesion, COALESCE(t.total, 0) AS total_sesion
       FROM cash_registers r
       JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
       LEFT JOIN cash_sessions s ON s.register_id = r.id AND s.cerrada_at IS NULL
       LEFT JOIN users u ON u.id = s.abierta_por
       LEFT JOIN (SELECT session_id, COUNT(*) AS ventas, SUM(total) AS total FROM sales WHERE estado <> 'ANULADA' GROUP BY session_id) t ON t.session_id = s.id
      WHERE pos.complex_id = ?${f.sql}${extra}
      ORDER BY pos.codigo, r.codigo`, params));
}

export async function createRegister(req, res) {
  requireFields(req.body, ['point_of_sale_id', 'codigo', 'nombre']);
  const id = await withTransaction(async (conn) => {
    await assertPosScope(conn, req, req.body.point_of_sale_id);
    const codigo = String(req.body.codigo).trim().toUpperCase();
    if (!/^[A-Z0-9]{1,10}$/.test(codigo)) throw new HttpError(400, 'Código de caja: 1 a 10 letras o números');
    const [r] = await conn.query('INSERT INTO cash_registers (point_of_sale_id, codigo, nombre) VALUES (?,?,?)', [req.body.point_of_sale_id, codigo, req.body.nombre]);
    await audit(conn, req, { entidad: 'cash_register', entidadId: r.insertId, accion: 'CREACION', valorNuevo: { point_of_sale_id: req.body.point_of_sale_id, codigo, nombre: req.body.nombre } });
    return r.insertId;
  });
  res.status(201).json({ id });
}

export async function openRegister(req, res) {
  const raw = req.body?.monto_inicial;
  if (raw === undefined || raw === null || raw === '') throw new HttpError(400, 'Indique el monto inicial de la caja (puede ser 0)');
  const monto = round2(Number(raw));
  if (!Number.isFinite(monto) || monto < 0) throw new HttpError(400, 'Monto inicial inválido: debe ser un número mayor o igual a 0');
  if (monto > 100_000_000) throw new HttpError(400, 'Monto inicial fuera de rango');
  const id = await withTransaction(async (conn) => {
    const [[reg]] = await conn.query(
      `SELECT r.* FROM cash_registers r JOIN points_of_sale pos ON pos.id = r.point_of_sale_id WHERE r.id = ? AND pos.complex_id = ? FOR UPDATE`,
      [req.params.id, req.complexId]);
    if (!reg) throw new HttpError(404, 'Caja no encontrada');
    await assertPosScope(conn, req, reg.point_of_sale_id);
    if (!reg.activo) throw new HttpError(422, 'La caja está inactiva');
    const [[open]] = await conn.query('SELECT id FROM cash_sessions WHERE register_id = ? AND cerrada_at IS NULL', [reg.id]);
    if (open) throw new HttpError(409, 'La caja ya está abierta');
    const [r] = await conn.query('INSERT INTO cash_sessions (register_id, abierta_por, monto_inicial) VALUES (?,?,?)', [reg.id, req.user.id, monto]);
    await audit(conn, req, { entidad: 'cash_session', entidadId: r.insertId, accion: 'APERTURA_CAJA', estadoNuevo: 'ABIERTA',
      valorNuevo: { usuario: req.user.nombre || req.user.id, usuario_id: req.user.id, caja_id: r.insertId, register_id: reg.id, saldo_inicial: monto, fecha: new Date().toISOString() } });
    return r.insertId;
  });
  emitSale(req, { type: 'register' });
  res.status(201).json({ session_id: id });
}

// Session summary and every cash figure: services/cashSession.js (single formula, expenses included)

export async function currentSession(req, res) {
  const summary = await withTransaction(async (conn) => {
    const [[reg]] = await conn.query(
      `SELECT r.* FROM cash_registers r JOIN points_of_sale pos ON pos.id = r.point_of_sale_id WHERE r.id = ? AND pos.complex_id = ?`, [req.params.id, req.complexId]);
    if (!reg) throw new HttpError(404, 'Caja no encontrada');
    await assertPosScope(conn, req, reg.point_of_sale_id);
    const [[s]] = await conn.query('SELECT id FROM cash_sessions WHERE register_id = ? AND cerrada_at IS NULL', [reg.id]);
    return s ? sessionSummary(conn, s.id) : null;
  });
  res.json(summary);
}

export async function closeRegister(req, res) {
  const raw = req.body?.efectivo_declarado;
  const declarado = raw === undefined || raw === null || raw === '' ? NaN : round2(Number(raw));
  if (!Number.isFinite(declarado) || declarado < 0) throw new HttpError(400, 'Indique el efectivo contado (número mayor o igual a 0)');
  const out = await withTransaction(async (conn) => {
    const { session } = await openSessionFor(conn, req, Number(req.params.id));
    const sum = await sessionSummary(conn, session.id);
    // Same formula as every screen/report (services/cashSession.js) — snapshot of every figure stored at closing
    const bal = calculateCashBalance(sum.balance, declarado);
    await conn.query(
      `UPDATE cash_sessions SET cerrada_por = ?, cerrada_at = NOW(), efectivo_esperado = ?, efectivo_declarado = ?, total_gastos = ?,
              total_ventas_efectivo = ?, total_ingresos = ?, total_retiros = ?, diferencia_cierre = ? WHERE id = ?`,
      [req.user.id, bal.saldo_esperado, declarado, bal.gastos, bal.ventas_efectivo, bal.ingresos, bal.retiros, bal.diferencia, session.id]);
    await audit(conn, req, { entidad: 'cash_session', entidadId: session.id, accion: 'CIERRE_CAJA', estadoAnterior: 'ABIERTA', estadoNuevo: 'CERRADA',
      valorNuevo: { usuario: req.user.nombre || req.user.id, usuario_id: req.user.id, caja_id: session.id, saldo_inicial: bal.saldo_inicial,
        ventas: bal.ventas_efectivo, ingresos: bal.ingresos, gastos: bal.gastos, retiros: bal.retiros,
        saldo_esperado: bal.saldo_esperado, saldo_contado: declarado, diferencia: bal.diferencia, estado_cierre: bal.estado_cierre } });
    return { ...sum, efectivo_declarado: declarado, diferencia: bal.diferencia, estado_cierre: bal.estado_cierre, balance: bal };
  });
  emitSale(req, { type: 'register' });
  res.json(out);
}

// ================================================================ VENTAS

export async function quote(req, res) {
  const out = await withTransaction(async (conn) => {
    const { pos } = await openSessionFor(conn, req, Number(req.body.register_id));
    return priceSale(conn, { complexId: req.complexId, pos, rawItems: req.body.items, descuento: req.body.descuento });
  });
  const { channelId, ...rest } = out;
  res.json(rest);
}

export async function create(req, res) {
  const sale = await withTransaction(async (conn) => {
    const s = await createSale(conn, req, req.body);
    await audit(conn, req, { entidad: 'sale', entidadId: s.id, accion: 'CREACION', estadoNuevo: 'CERRADA',
      valorNuevo: { numero: s.numero, total: s.total, pagado: s.pagado, condicion: req.body.condicion || 'CONTADO', customer_id: s.customer_id,
        items: s.priced.lines.map((l) => ({ product_id: l.product_id, cantidad: l.cantidad, precio: l.precio_unitario })) } });
    return s;
  });
  emitSale(req, { type: 'created', id: sale.id, point_of_sale_id: sale.point_of_sale_id });
  const { priced, ...rest } = sale;
  res.status(201).json({ ...rest, iva: priced.iva, subtotal: priced.subtotal, impuestos: priced.impuestos });
}

/** Historial: ?point_of_sale_id ?register_id ?session_id ?user_id(vendedor) ?desde ?hasta ?q(número/cliente) ?estado */
export async function list(req, res) {
  const f = posFilter(req);
  const where = ['s.complex_id = ?'];
  const params = [req.complexId, ...f.params];
  if (f.sql) where.push('pos.id = ?');
  const q = req.query;
  for (const [k, col] of [['point_of_sale_id', 's.point_of_sale_id'], ['register_id', 's.register_id'], ['session_id', 's.session_id'], ['customer_id', 's.customer_id'], ['user_id', 's.user_id']]) {
    if (q[k]) { where.push(`${col} = ?`); params.push(Number(q[k])); }
  }
  if (q.estado) { where.push('s.estado = ?'); params.push(q.estado); }
  if (q.desde) { where.push('s.created_at >= ?'); params.push(q.desde); }
  if (q.hasta) { where.push('s.created_at < ? + INTERVAL 1 DAY'); params.push(q.hasta); }
  const srch = applySearch(where, params, q.q, ['s.numero', 'c.nombre', 'c.dni']);
  res.json(await query(
    `SELECT s.id, s.numero, s.created_at, s.condicion, s.estado, s.total, s.descuento, s.impuestos,
            c.nombre AS cliente, c.tipo AS tipo_cliente, u.nombre AS usuario, r.nombre AS caja, pos.codigo AS pos_codigo,
            COALESCE(pg.pagado, 0) AS pagado,
            (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS productos,
            (SELECT COALESCE(SUM(si.cantidad - si.cantidad_anulada), 0) FROM sale_items si WHERE si.sale_id = s.id) AS unidades
       FROM sales s
       JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
       JOIN cash_registers r ON r.id = s.register_id
       JOIN customers c ON c.id = s.customer_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN (SELECT sale_id, SUM(monto) AS pagado FROM payments WHERE concepto = 'VENTA' GROUP BY sale_id) pg ON pg.sale_id = s.id
      WHERE ${where.join(' AND ')}
      ORDER BY ${srch.orderBy}s.id DESC LIMIT 300`, [...params, ...srch.orderParams]));
}

export async function detail(req, res) {
  const [s] = await query(
    `SELECT s.*, c.nombre AS cliente, c.dni, c.telefono, c.tipo AS tipo_cliente, u.nombre AS usuario, r.nombre AS caja,
            pos.codigo AS pos_codigo, pos.nombre AS punto_venta, pos.direccion AS pos_direccion
       FROM sales s JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id
       JOIN cash_registers r ON r.id = s.register_id JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
      WHERE s.id = ? AND s.complex_id = ?`, [req.params.id, req.complexId]);
  if (!s || (req.user.rol === 'PUNTO_VENTA' && s.point_of_sale_id !== req.user.point_of_sale_id)) throw new HttpError(404, 'Venta no encontrada');
  const [items, pagos, cuenta, auditoria, bloqueo] = await Promise.all([
    query(`SELECT si.*, p.sku, p.nombre_producto, p.unidad_medida FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id = ? ORDER BY p.nombre_producto`, [s.id]),
    query(`SELECT py.id, py.metodo, py.monto, py.concepto, py.created_at, u.nombre AS usuario FROM payments py JOIN users u ON u.id = py.user_id WHERE py.sale_id = ? ORDER BY py.id`, [s.id]),
    query(`SELECT id, tipo, debe, haber, descripcion, created_at FROM customer_ledger WHERE sale_id = ? ORDER BY id`, [s.id]),
    listAudit(pool, { entidad: 'sale', entidadId: s.id }),
    saleVoidLock(pool, s.id),
  ]);
  // IVA discriminado sobre lo vigente (descontando anulaciones), prorrateando el descuento global
  const bruto = items.reduce((a, i) => a + Number(i.total), 0);
  const factor = bruto ? Number(s.total) / bruto : 0;
  const iva = {};
  for (const i of items) {
    const final = Number(i.precio_unitario) * (i.cantidad - i.cantidad_anulada) * factor;
    iva[i.alicuota_iva] = round2((iva[i.alicuota_iva] || 0) + final - final / (1 + Number(i.alicuota_iva) / 100));
  }
  // anulable/anulacion_bloqueada: only for display; the rule is enforced again by POST /sales/:id/void
  res.json({ ...s, anulable: !bloqueo && s.estado !== 'ANULADA', anulacion_bloqueada: bloqueo ? { ...bloqueo, mensaje: VOID_BLOCKED_MESSAGE } : null,
    items, pagos, cuenta, auditoria, iva_vigente: Object.entries(iva).map(([alicuota, monto]) => ({ alicuota: Number(alicuota), monto })) });
}

export async function voidSaleHandler(req, res) {
  let r;
  try {
    r = await voidTx(req);
  } catch (e) {
    // Blocked attempt on an audited/approved sale: recorded OUTSIDE the rolled-back transaction so it persists
    if (e.voidBlocked) {
      const { sale, lock } = e.voidBlocked;
      await audit(pool, req, { entidad: 'sale', entidadId: sale.id, accion: 'ANULACION_BLOQUEADA', estadoAnterior: sale.estado, estadoNuevo: sale.estado,
        detalle: { usuario: req.user.nombre ?? null, rol: req.user.rol, motivo_bloqueo: lock.motivo, revision_id: lock.revision_id,
          fecha_revision: lock.fecha_revision, motivo_solicitado: req.body?.motivo ?? null, con_codigo: Boolean(req.body?.codigo) } });
    }
    throw e;
  }
  emitSale(req, { type: 'void', id: r.sale.id, point_of_sale_id: r.sale.point_of_sale_id });
  res.json({ ok: true, estado: r.estado, monto: r.monto, devolucion: r.devolucion, nota_credito: r.notaCredito });
}

function voidTx(req) {
  return withTransaction(async (conn) => {
    const out = await voidSale(conn, req, Number(req.params.id), req.body || {});
    await audit(conn, req, { entidad: 'sale', entidadId: out.sale.id, accion: out.estado === 'ANULADA' ? 'ANULACION' : 'ANULACION_PARCIAL',
      estadoAnterior: out.sale.estado, estadoNuevo: out.estado,
      valorAnterior: { total: out.sale.total },
      valorNuevo: { anulado: out.monto, devolucion: out.devolucion, nota_credito: out.notaCredito, lineas: out.lines.map((l) => ({ product_id: l.product_id, cantidad: l.anular })) },
      detalle: { motivo: req.body.motivo, codigo_autorizacion_id: out.codeId, autorizado_por: out.codeId ? 'codigo' : 'permiso' } });
    return out;
  });
}

// ================================================================ CÓDIGOS DE AUTORIZACIÓN

export async function createAuthCode(req, res) {
  const out = await withTransaction(async (conn) => {
    const c = await generateAuthCode(conn, req, { motivo: req.body?.motivo });
    // El código en claro NO se audita (solo su id): queda únicamente en esta respuesta
    await audit(conn, req, { entidad: 'authorization_code', entidadId: c.id, accion: 'GENERACION', estadoNuevo: 'VIGENTE', detalle: { motivo: req.body?.motivo || null, minutos: c.minutos } });
    return c;
  });
  res.status(201).json(out);
}

export async function listAuthCodes(req, res) {
  await query(`UPDATE authorization_codes SET estado = 'EXPIRADO' WHERE complex_id = ? AND estado = 'VIGENTE' AND fecha_expiracion <= NOW()`, [req.complexId]);
  res.json(await query(
    `SELECT a.id, a.estado, a.motivo, a.fecha_generacion, a.fecha_expiracion, a.usado_at, g.nombre AS generado_por, u.nombre AS usado_por, s.numero AS venta
       FROM authorization_codes a JOIN users g ON g.id = a.usuario_generador LEFT JOIN users u ON u.id = a.usado_por LEFT JOIN sales s ON s.id = a.sale_id
      WHERE a.complex_id = ? ORDER BY a.id DESC LIMIT 100`, [req.complexId]));
}

export async function revokeAuthCode(req, res) {
  await withTransaction(async (conn) => {
    const [r] = await conn.query(`UPDATE authorization_codes SET estado = 'REVOCADO' WHERE id = ? AND complex_id = ? AND estado = 'VIGENTE'`, [req.params.id, req.complexId]);
    if (!r.affectedRows) throw new HttpError(404, 'Código vigente no encontrado');
    await audit(conn, req, { entidad: 'authorization_code', entidadId: Number(req.params.id), accion: 'REVOCACION', estadoAnterior: 'VIGENTE', estadoNuevo: 'REVOCADO' });
  });
  res.json({ ok: true });
}

// ================================================================ CLIENTES Y CUENTA CORRIENTE

const CUSTOMER_FIELDS = ['nombre', 'dni', 'telefono', 'email', 'direccion', 'limite_credito', 'activo'];

function normCustomer(b, base = {}) {
  const v = (k) => (b[k] === undefined ? base[k] : (b[k] === '' ? null : b[k]));
  const out = {
    nombre: String(v('nombre') ?? '').trim(),
    dni: v('dni') ? String(v('dni')).replace(/\D/g, '') : null,
    telefono: v('telefono') ? String(v('telefono')).replace(/[^\d+]/g, '') : null,
    email: v('email') ? String(v('email')).trim().toLowerCase() : null,
    direccion: v('direccion') ?? null,
    limite_credito: v('limite_credito') === null || v('limite_credito') === undefined ? null : round2(v('limite_credito')),
    activo: b.activo === undefined ? (base.activo ?? 1) : Number(Boolean(b.activo)),
  };
  if (!out.nombre) throw new HttpError(400, 'El nombre es obligatorio');
  if (!out.dni || out.dni.length < 6 || out.dni.length > 11) throw new HttpError(400, 'DNI/CUIT inválido (6 a 11 dígitos)');
  if (out.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) throw new HttpError(400, 'Email inválido');
  if (out.limite_credito !== null && !(out.limite_credito >= 0)) throw new HttpError(400, 'Límite de crédito inválido');
  return out;
}

/** Búsqueda por DNI, nombre, teléfono o email; incluye saldo (una consulta agregada, sin N+1). */
export async function searchCustomers(req, res) {
  const q = String(req.query.q || '').trim();
  const where = ['c.complex_id = ?', 'c.deleted_at IS NULL'];
  const params = [req.complexId];
  if (req.query.tipo) { where.push('c.tipo = ?'); params.push(req.query.tipo); }
  if (req.query.con_saldo === '1') where.push('COALESCE(l.saldo, 0) <> 0');
  if (req.query.activo === '1') where.push('c.activo = 1'); // order forms: only active customers
  const s = applySearch(where, params, q, ['c.nombre', 'c.dni', 'c.telefono', 'c.email']);
  res.json(await query(
    `SELECT c.id, c.tipo, c.nombre, c.dni, c.telefono, c.email, c.direccion, c.limite_credito, c.activo, COALESCE(l.saldo, 0) AS saldo
       FROM customers c
       LEFT JOIN (SELECT customer_id, SUM(debe - haber) AS saldo FROM customer_ledger GROUP BY customer_id) l ON l.customer_id = c.id
      WHERE ${where.join(' AND ')}
      ORDER BY ${s.orderBy}c.tipo = 'REGISTRADO' DESC, c.nombre LIMIT ${s.active ? 25 : 200}`, [...params, ...s.orderParams]));
}

export async function createCustomer(req, res) {
  const c = normCustomer(req.body);
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      `INSERT INTO customers (complex_id, tipo, nombre, dni, telefono, email, direccion, limite_credito) VALUES (?, 'REGISTRADO', ?,?,?,?,?,?)`,
      [req.complexId, c.nombre, c.dni, c.telefono, c.email, c.direccion, c.limite_credito]);
    await audit(conn, req, { entidad: 'customer', entidadId: r.insertId, accion: 'CREACION', valorNuevo: c });
    return r.insertId;
  });
  res.status(201).json({ id });
}

/** Edición. Un cliente OCASIONAL puede convertirse en REGISTRADO completando DNI. */
export async function updateCustomer(req, res) {
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM customers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Cliente no encontrado');
    const after = normCustomer(req.body, before);
    if (after.limite_credito !== null && Number(before.limite_credito ?? -1) !== after.limite_credito) {
      const saldo = await customerBalance(conn, before.id);
      if (saldo > after.limite_credito) throw new HttpError(409, `El saldo actual (${saldo}) supera el límite propuesto`);
    }
    await conn.query(
      `UPDATE customers SET tipo = 'REGISTRADO', nombre = ?, dni = ?, telefono = ?, email = ?, direccion = ?, limite_credito = ?, activo = ? WHERE id = ?`,
      [after.nombre, after.dni, after.telefono, after.email, after.direccion, after.limite_credito, after.activo, before.id]);
    await auditChange(conn, req, { entidad: 'customer', entidadId: before.id, before, after: { ...after, tipo: 'REGISTRADO' }, fields: [...CUSTOMER_FIELDS, 'tipo'] });
  });
  res.json({ ok: true });
}

/** Cuenta corriente con saldo acumulado por movimiento (window function, una consulta). */
export async function account(req, res) {
  const [c] = await query('SELECT id, tipo, nombre, dni, telefono, email, limite_credito FROM customers WHERE id = ? AND complex_id = ?', [req.params.id, req.complexId]);
  if (!c) throw new HttpError(404, 'Cliente no encontrado');
  const movimientos = await query(
    `SELECT l.id, l.tipo, l.debe, l.haber, l.descripcion, l.created_at, l.sale_id, l.payment_id, s.numero AS venta, u.nombre AS usuario,
            SUM(l.debe - l.haber) OVER (ORDER BY l.id) AS saldo
       FROM customer_ledger l LEFT JOIN sales s ON s.id = l.sale_id JOIN users u ON u.id = l.user_id
      WHERE l.customer_id = ? ORDER BY l.id DESC LIMIT 500`, [c.id]);
  const saldo = await customerBalance(pool, c.id);
  res.json({ ...c, saldo, disponible: c.limite_credito === null ? null : round2(Number(c.limite_credito) - saldo), movimientos });
}

/** Cobranza a cuenta corriente: { register_id, metodo, monto }. No admite cobrar más que el saldo. */
export async function receivePayment(req, res) {
  const monto = round2(req.body?.monto);
  if (!(monto > 0)) throw new HttpError(400, 'Monto inválido');
  if (!['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'OTRO'].includes(req.body?.metodo)) throw new HttpError(400, 'Método de pago inválido');
  const observaciones = String(req.body?.observaciones ?? '').trim() || null;
  if (observaciones && observaciones.length > 255) throw new HttpError(400, 'Observaciones: máximo 255 caracteres');
  const out = await withTransaction(async (conn) => {
    const [[c]] = await conn.query('SELECT id, nombre FROM customers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [req.params.id, req.complexId]);
    if (!c) throw new HttpError(404, 'Cliente no encontrado');
    const { session } = await openSessionFor(conn, req, Number(req.body.register_id));
    const saldo = await customerBalance(conn, c.id, { lock: true });
    if (monto > saldo) throw new HttpError(422, `El cliente debe ${saldo}: no se puede cobrar ${monto}`);
    const [p] = await conn.query(
      `INSERT INTO payments (complex_id, session_id, customer_id, metodo, monto, concepto, user_id, observaciones) VALUES (?,?,?,?,?, 'COBRANZA', ?, ?)`,
      [req.complexId, session.id, c.id, req.body.metodo, monto, req.user.id, observaciones]);
    await conn.query(
      `INSERT INTO customer_ledger (customer_id, tipo, haber, payment_id, descripcion, user_id) VALUES (?, 'PAGO', ?, ?, ?, ?)`,
      [c.id, monto, p.insertId, `Cobranza ${req.body.metodo.toLowerCase()}`, req.user.id]);
    await audit(conn, req, { entidad: 'customer', entidadId: c.id, accion: 'COBRANZA', valorAnterior: { saldo }, valorNuevo: { saldo: round2(saldo - monto) }, detalle: { monto, metodo: req.body.metodo } });
    return { saldo: round2(saldo - monto), payment_id: p.insertId, recibo: `R-${String(p.insertId).padStart(8, '0')}` };
  });
  emitSale(req, { type: 'payment' });
  res.status(201).json(out);
}

/** Ajuste manual de cuenta corriente (solo administración: permiso ventas.anular). { lado: 'DEBE'|'HABER', monto, motivo } */
export async function adjustAccount(req, res) {
  const monto = round2(req.body?.monto);
  const motivo = String(req.body?.motivo || '').trim();
  if (!(monto > 0) || !['DEBE', 'HABER'].includes(req.body?.lado) || !motivo) throw new HttpError(400, 'Indique lado (DEBE/HABER), monto y motivo');
  const out = await withTransaction(async (conn) => {
    const [[c]] = await conn.query('SELECT id FROM customers WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [req.params.id, req.complexId]);
    if (!c) throw new HttpError(404, 'Cliente no encontrado');
    const saldo = await customerBalance(conn, c.id, { lock: true });
    await conn.query(`INSERT INTO customer_ledger (customer_id, tipo, debe, haber, descripcion, user_id) VALUES (?, 'AJUSTE', ?, ?, ?, ?)`,
      [c.id, req.body.lado === 'DEBE' ? monto : 0, req.body.lado === 'HABER' ? monto : 0, `Ajuste: ${motivo}`.slice(0, 255), req.user.id]);
    const nuevo = round2(saldo + (req.body.lado === 'DEBE' ? monto : -monto));
    await audit(conn, req, { entidad: 'customer', entidadId: c.id, accion: 'AJUSTE_CUENTA', valorAnterior: { saldo }, valorNuevo: { saldo: nuevo }, detalle: { motivo } });
    return { saldo: nuevo };
  });
  res.status(201).json(out);
}

/** Catálogo del mostrador: precio del canal del PV y stock del PV (una consulta). */
/**
 * Catalog of the POS terminal (direct and quick sales): ONLY products with stock > 0 at the PV — an item that cannot be
 * sold is never offered. Products without stock stay visible where they can still be requested or quoted
 * (orders, PV replenishment, Nuestros productos, Productos) with a "Sin stock" badge. createSale re-checks the stock
 * under lock, so a race (last unit sold by another register) still fails safely with 409.
 */
export async function posCatalog(req, res) {
  const out = await withTransaction(async (conn) => {
    const { pos } = await openSessionFor(conn, req, Number(req.query.register_id));
    const channelId = pos.sales_channel_id || (await conn.query(`SELECT id FROM sales_channels WHERE complex_id = ? AND codigo = 'MINORISTA'`, [pos.complex_id]))[0][0]?.id;
    const [rows] = await conn.query(
      `SELECT p.id, p.sku, p.nombre_producto, p.unidad_medida, p.alicuota_iva, COALESCE(ps.stock_actual, 0) AS stock, pr.precio,
              (SELECT i.archivo FROM product_images i WHERE i.product_id = p.id AND i.deleted_at IS NULL
                ORDER BY i.es_principal DESC, i.orden, i.id LIMIT 1) AS imagen_archivo
         FROM products p
         JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
         JOIN pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ? AND ps.asignado = 1 AND ps.stock_actual > 0
        WHERE p.complex_id = ? AND p.activo = 1 ORDER BY p.nombre_producto`, [channelId, req.complexId, pos.id, req.complexId]);
    // Main image (uniform 480×480 thumbnail) for the product cards
    return rows.map(({ imagen_archivo: a, ...r }) => ({ ...r, imagen: a ? `/uploads/${req.complexId}/${a}_t.webp` : null }));
  });
  res.json(out);
}

/** Cash-closing receipt (print view /imprimir/caja/:id/cierre): every figure of the official formula. */
export async function sessionClosing(req, res) {
  const [[s]] = await pool.query(
    `SELECT cs.id, cs.abierta_at, cs.cerrada_at, r.nombre AS caja, r.point_of_sale_id, pos.codigo AS pos_codigo, pos.nombre AS punto_venta,
            ua.nombre AS abierta_por, uc.nombre AS cerrada_por
       FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
       JOIN users ua ON ua.id = cs.abierta_por LEFT JOIN users uc ON uc.id = cs.cerrada_por
      WHERE cs.id = ? AND pos.complex_id = ?`, [req.params.id, req.complexId]);
  if (!s) throw new HttpError(404, 'Caja no encontrada');
  await assertPosScope(pool, req, s.point_of_sale_id);
  const t = await sessionTotal(pool, s.id);
  res.json({ ...s, ...t, movimientos: await movementsBySession(pool, s.id) });
}
