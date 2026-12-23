import crypto from 'node:crypto';
import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { logEvent } from '../utils/logger.js';
import {
  BLOCK_MESSAGES, accessBlock, auditSub, evaluate, platformContact, runDueCheck, today,
} from '../services/subscriptions.js';
import * as mp from '../services/mercadopago.js';

/**
 * ADMINISTRACIÓN DE SUSCRIPCIONES — only the platform owner (SUPER_ADMIN, the "administrador general" of
 * NodoLogístico; routes with authorize(SA)). A complex administrator only reaches its OWN subscription (/subscription).
 * Every change is audited in audit_log (entidad 'subscription' / 'complex' / 'mercadopago'): user, date, IP, action,
 * previous and new state, reason.
 */
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const CURRENCIES = new Set(['ARS', 'USD']);
const MEDIOS = new Set(['TRANSFERENCIA', 'EFECTIVO', 'OTRO']);
const PAGE = 25;
const motivoOf = (b, required = false) => {
  const m = String(b?.motivo ?? '').trim().slice(0, 300);
  if (required && !m) throw new HttpError(400, 'Indique el motivo');
  return m || null;
};

function subFields(b, before = {}) {
  const pick = (k) => (b[k] === undefined ? before[k] : b[k]);
  const out = {
    plan: String(pick('plan') ?? 'Mensual').trim().slice(0, 80) || 'Mensual',
    importe_mensual: r2(pick('importe_mensual')),
    moneda: String(pick('moneda') ?? 'ARS').toUpperCase(),
    dia_vencimiento: Number(pick('dia_vencimiento') ?? 10),
    dias_gracia: Number(pick('dias_gracia') ?? 0),
    observaciones: pick('observaciones') ? String(pick('observaciones')).trim().slice(0, 1000) : null,
  };
  if (!(out.importe_mensual >= 0 && out.importe_mensual < 1e10)) throw new HttpError(400, 'Importe mensual inválido');
  if (!CURRENCIES.has(out.moneda)) throw new HttpError(400, 'Moneda inválida (ARS o USD)');
  if (!Number.isInteger(out.dia_vencimiento) || out.dia_vencimiento < 1 || out.dia_vencimiento > 28) throw new HttpError(400, 'El día de vencimiento debe estar entre 1 y 28');
  if (!Number.isInteger(out.dias_gracia) || out.dias_gracia < 0 || out.dias_gracia > 60) throw new HttpError(400, 'Días de gracia: entre 0 y 60');
  return out;
}

const SALDO_SQL = `(SELECT COALESCE(SUM(p.importe - p.pagado), 0) FROM subscription_periods p WHERE p.subscription_id = s.id AND p.estado = 'PENDIENTE')`;

/** GET /admin/subscriptions?filtro=&q=&page= — indicators + list (every complex, with or without subscription). */
export async function list(req, res) {
  const filtro = String(req.query.filtro || 'todos');
  const where = [];
  const params = [];
  const F = {
    activos: 'c.activo = 1', inactivos: 'c.activo = 0', al_dia: "s.estado = 'ACTIVA'", pendientes: "s.estado = 'PENDIENTE_PAGO'",
    vencidos: "s.estado = 'VENCIDA'", suspendidos: "s.estado = 'SUSPENDIDA'", cancelados: "s.estado = 'CANCELADA'", sin_suscripcion: 's.id IS NULL',
  };
  if (F[filtro]) where.push(F[filtro]);
  const q = String(req.query.q || '').trim();
  if (q) { where.push('c.nombre LIKE ?'); params.push(`%${q.replace(/[%_]/g, '\\$&')}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) total FROM complexes c LEFT JOIN subscriptions s ON s.complex_id = c.id ${w}`, params);
  const [items] = await pool.query(
    `SELECT c.id AS complex_id, c.nombre, c.activo AS complex_activo, s.id, s.plan, s.importe_mensual, s.moneda, s.dia_vencimiento, s.estado,
            (SELECT GROUP_CONCAT(u.nombre ORDER BY u.id SEPARATOR ', ') FROM users u WHERE u.complex_id = c.id AND u.rol = 'ADMIN_COMPLEJO' AND u.activo = 1) AS responsable,
            (SELECT MIN(p.vencimiento) FROM subscription_periods p WHERE p.subscription_id = s.id AND p.estado = 'PENDIENTE') AS proximo_vencimiento,
            (SELECT MAX(sp.fecha) FROM subscription_payments sp WHERE sp.subscription_id = s.id AND sp.estado = 'APROBADO') AS ultimo_pago,
            ${SALDO_SQL} AS saldo
       FROM complexes c LEFT JOIN subscriptions s ON s.complex_id = c.id ${w}
      ORDER BY FIELD(s.estado, 'VENCIDA', 'PENDIENTE_PAGO', 'SUSPENDIDA', 'ACTIVA', 'CANCELADA'), c.nombre LIMIT ? OFFSET ?`,
    [...params, PAGE, (page - 1) * PAGE]);
  const [[k]] = await pool.query(
    `SELECT COUNT(*) total, SUM(c.activo = 1) activos, SUM(c.activo = 0) inactivos,
            SUM(s.estado = 'ACTIVA') al_dia, SUM(s.estado = 'VENCIDA') vencidas, SUM(s.estado = 'PENDIENTE_PAGO') pendientes,
            SUM(s.estado = 'SUSPENDIDA') suspendidas, SUM(s.id IS NULL) sin_suscripcion
       FROM complexes c LEFT JOIN subscriptions s ON s.complex_id = c.id`);
  const [[m]] = await pool.query(
    `SELECT (SELECT COALESCE(SUM(p.importe - p.pagado), 0) FROM subscription_periods p WHERE p.estado = 'PENDIENTE') AS pendiente_cobro,
            (SELECT COALESCE(SUM(sp.importe), 0) FROM subscription_payments sp WHERE sp.estado = 'APROBADO'
                AND sp.fecha >= DATE_FORMAT(CURDATE(), '%Y-%m-01')) AS cobrado_mes`);
  const [proximos] = await pool.query(
    `SELECT c.nombre, p.periodo, p.vencimiento, p.importe - p.pagado AS saldo, s.moneda
       FROM subscription_periods p JOIN subscriptions s ON s.id = p.subscription_id JOIN complexes c ON c.id = s.complex_id
      WHERE p.estado = 'PENDIENTE' AND p.vencimiento BETWEEN CURDATE() AND CURDATE() + INTERVAL 10 DAY ORDER BY p.vencimiento LIMIT 10`);
  const num = (o) => Object.fromEntries(Object.entries(o).map(([key, v]) => [key, Number(v || 0)]));
  res.json({ kpis: { ...num(k), ...num(m), proximos_vencimientos: proximos.length }, proximos, items, total: Number(total), page, pages: Math.max(1, Math.ceil(total / PAGE)) });
}

async function loadSub(db, id) {
  const [[s]] = await db.query(`SELECT s.*, c.nombre AS complex_nombre, c.activo AS complex_activo FROM subscriptions s JOIN complexes c ON c.id = s.complex_id WHERE s.id = ?`, [id]);
  if (!s) throw new HttpError(404, 'Suscripción no encontrada');
  return s;
}

/** GET /admin/subscriptions/:id — detail: periods, payments, payment orders, accumulated debt, audit trail. */
export async function detail(req, res) {
  const s = await loadSub(pool, req.params.id);
  const [[periods], [payments], [orders], [hist]] = await Promise.all([
    pool.query('SELECT * FROM subscription_periods WHERE subscription_id = ? ORDER BY periodo DESC', [s.id]),
    pool.query(`SELECT sp.*, u.nombre AS registrado_por, p.periodo FROM subscription_payments sp LEFT JOIN users u ON u.id = sp.user_id
                 LEFT JOIN subscription_periods p ON p.id = sp.period_id WHERE sp.subscription_id = ? ORDER BY sp.fecha DESC, sp.id DESC`, [s.id]),
    pool.query('SELECT id, period_id, external_reference, init_point, importe, created_at FROM subscription_payment_orders WHERE subscription_id = ? ORDER BY id DESC LIMIT 20', [s.id]),
    pool.query(`SELECT a.accion, a.estado_anterior, a.estado_nuevo, a.valor_anterior, a.valor_nuevo, a.detalle, a.created_at, a.ip, u.nombre AS usuario
                  FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
                 WHERE (a.entidad = 'subscription' AND a.entidad_id = ?) OR (a.entidad = 'complex' AND a.entidad_id = ? AND a.accion IN ('ACTIVACION', 'DESACTIVACION'))
                 ORDER BY a.id DESC LIMIT 100`, [s.id, s.complex_id]),
  ]);
  const deuda = periods.filter((p) => p.estado === 'PENDIENTE').reduce((a, p) => a + Number(p.importe) - Number(p.pagado), 0);
  res.json({ ...s, deuda: r2(deuda), bloqueo: accessBlock(s.complex_activo, s.estado), periods, payments, orders, historial: hist });
}

/** POST /admin/complexes/:id/subscription — creates the subscription of a complex (one per complex). */
export async function create(req, res) {
  requireFields(req.body, ['importe_mensual', 'fecha_inicio']);
  const f = subFields(req.body);
  const inicio = String(req.body.fecha_inicio).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio)) throw new HttpError(400, 'Fecha de inicio inválida');
  const id = await withTransaction(async (conn) => {
    const [[c]] = await conn.query('SELECT id FROM complexes WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!c) throw new HttpError(404, 'Complejo no encontrado');
    const [[dup]] = await conn.query('SELECT id FROM subscriptions WHERE complex_id = ?', [c.id]);
    if (dup) throw new HttpError(409, 'El complejo ya tiene una suscripción');
    const [ins] = await conn.query(
      `INSERT INTO subscriptions (complex_id, plan, importe_mensual, moneda, fecha_inicio, dia_vencimiento, dias_gracia, observaciones) VALUES (?,?,?,?,?,?,?,?)`,
      [c.id, f.plan, f.importe_mensual, f.moneda, inicio, f.dia_vencimiento, f.dias_gracia, f.observaciones]);
    await auditSub(conn, req, c.id, ins.insertId, 'CREACION', { despues: 'ACTIVA', valorNuevo: { ...f, fecha_inicio: inicio } });
    await evaluate(conn, ins.insertId, { req, motivo: 'Alta de la suscripción' });
    return ins.insertId;
  });
  res.status(201).json({ id });
}

/** PUT /admin/subscriptions/:id — plan, amount (applies to periods not yet billed), due day, grace, notes. */
export async function update(req, res) {
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!before) throw new HttpError(404, 'Suscripción no encontrada');
    const f = subFields(req.body, before);
    await conn.query('UPDATE subscriptions SET plan = ?, importe_mensual = ?, moneda = ?, dia_vencimiento = ?, dias_gracia = ?, observaciones = ? WHERE id = ?',
      [f.plan, f.importe_mensual, f.moneda, f.dia_vencimiento, f.dias_gracia, f.observaciones, before.id]);
    const changed = Object.keys(f).filter((k) => String(f[k] ?? '') !== String(before[k] ?? ''));
    if (changed.length) {
      await auditSub(conn, req, before.complex_id, before.id, 'MODIFICACION', {
        valorAnterior: Object.fromEntries(changed.map((k) => [k, before[k]])), valorNuevo: Object.fromEntries(changed.map((k) => [k, f[k]])),
        detalle: { motivo: motivoOf(req.body) } });
    }
    await evaluate(conn, before.id, { req, motivo: 'Modificación de la suscripción' });
  });
  res.json({ ok: true });
}

/** PATCH /admin/subscriptions/:id/estado { accion: SUSPENDER | REACTIVAR | CANCELAR, motivo } */
export async function setState(req, res) {
  const accion = String(req.body?.accion || '').toUpperCase();
  const target = { SUSPENDER: 'SUSPENDIDA', CANCELAR: 'CANCELADA', REACTIVAR: null }[accion];
  if (target === undefined) throw new HttpError(400, 'Acción inválida (SUSPENDER, REACTIVAR o CANCELAR)');
  const motivo = motivoOf(req.body, true);
  const out = await withTransaction(async (conn) => {
    const [[s]] = await conn.query('SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!s) throw new HttpError(404, 'Suscripción no encontrada');
    // REACTIVAR leaves the manual state and lets the periods decide (ACTIVA / PENDIENTE_PAGO / VENCIDA if it still owes)
    const nuevo = target ?? 'ACTIVA';
    if (target && s.estado === target) throw new HttpError(409, `La suscripción ya está ${target.toLowerCase()}`);
    if (!target && !['SUSPENDIDA', 'CANCELADA'].includes(s.estado)) throw new HttpError(409, 'Solo se reactiva una suscripción suspendida o cancelada');
    await conn.query('UPDATE subscriptions SET estado = ?, estado_desde = CURRENT_TIMESTAMP WHERE id = ?', [nuevo, s.id]);
    await auditSub(conn, req, s.complex_id, s.id, accion, { antes: s.estado, despues: nuevo, detalle: { motivo } });
    return evaluate(conn, s.id, { req, motivo: `${accion}: ${motivo}` });
  });
  res.json({ ok: true, estado: out.estado });
}

/** PATCH /admin/complexes/:id/activo { activo, motivo } — administrative state of the complex (audited). */
export async function setComplexActive(req, res) {
  if (typeof req.body?.activo !== 'boolean') throw new HttpError(400, 'Indique activo: true o false');
  const motivo = motivoOf(req.body, !req.body.activo);
  await withTransaction(async (conn) => {
    const [[c]] = await conn.query('SELECT id, activo FROM complexes WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!c) throw new HttpError(404, 'Complejo no encontrado');
    if (Boolean(c.activo) === req.body.activo) return;
    await conn.query('UPDATE complexes SET activo = ? WHERE id = ?', [Number(req.body.activo), c.id]);
    await conn.query(
      `INSERT INTO audit_log (complex_id, user_id, entidad, entidad_id, accion, estado_anterior, estado_nuevo, ip, detalle) VALUES (?,?,?,?,?,?,?,?,?)`,
      [c.id, req.user.id, 'complex', c.id, req.body.activo ? 'ACTIVACION' : 'DESACTIVACION', c.activo ? 'ACTIVO' : 'INACTIVO',
        req.body.activo ? 'ACTIVO' : 'INACTIVO', req.ip || null, JSON.stringify({ motivo })]);
  });
  res.json({ ok: true });
}

/**
 * POST /admin/subscriptions/:id/payments — manual payment (transfer, cash, other). It goes to the given period or the
 * oldest one with balance; it never exceeds the balance, so it cannot duplicate a period already paid (by Mercado
 * Pago or manually).
 */
export async function manualPayment(req, res) {
  requireFields(req.body, ['importe', 'medio']);
  const importe = r2(req.body.importe);
  const medio = String(req.body.medio).toUpperCase();
  if (!(importe > 0 && importe < 1e10)) throw new HttpError(400, 'Importe inválido');
  if (!MEDIOS.has(medio)) throw new HttpError(400, 'Medio inválido (TRANSFERENCIA, EFECTIVO u OTRO)');
  const fecha = req.body.fecha ? String(req.body.fecha).slice(0, 10) : today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || fecha > today()) throw new HttpError(400, 'Fecha inválida (no puede ser futura)');
  const out = await withTransaction(async (conn) => {
    const s = await loadSub(conn, req.params.id);
    await evaluate(conn, s.id, { req }); // periods up to date before choosing one
    const [[p]] = req.body.period_id
      ? await conn.query('SELECT * FROM subscription_periods WHERE id = ? AND subscription_id = ? FOR UPDATE', [req.body.period_id, s.id])
      : await conn.query("SELECT * FROM subscription_periods WHERE subscription_id = ? AND estado = 'PENDIENTE' ORDER BY periodo LIMIT 1 FOR UPDATE", [s.id]);
    if (!p) throw new HttpError(404, req.body.period_id ? 'Período no encontrado' : 'No hay períodos con saldo pendiente');
    const saldo = r2(Number(p.importe) - Number(p.pagado));
    if (p.estado !== 'PENDIENTE' || saldo <= 0) throw new HttpError(409, `El período ${p.periodo} ya está pagado`);
    if (importe > saldo) throw new HttpError(409, `El importe supera el saldo del período ${p.periodo} (${saldo})`);
    const [ins] = await conn.query(
      `INSERT INTO subscription_payments (subscription_id, period_id, importe, moneda, fecha, medio, estado, referencia, observaciones, user_id)
       VALUES (?,?,?,?,?,?, 'APROBADO', ?,?,?)`,
      [s.id, p.id, importe, s.moneda, `${fecha} 12:00:00`, medio, req.body.referencia ? String(req.body.referencia).slice(0, 120) : null,
        req.body.observaciones ? String(req.body.observaciones).slice(0, 500) : null, req.user.id]);
    await auditSub(conn, req, s.complex_id, s.id, 'PAGO_MANUAL', { valorNuevo: { payment_id: ins.insertId, periodo: p.periodo, importe, medio, fecha, referencia: req.body.referencia || null } });
    const ev = await evaluate(conn, s.id, { req, motivo: `Pago manual ${p.periodo}` });
    return { payment_id: ins.insertId, periodo: p.periodo, estado: ev.estado };
  });
  res.status(201).json(out);
}

/** Creates (or reuses, if the amount did not change) the Checkout Pro order of a period. */
async function paymentLink(subId, periodId, userId) {
  const [[s]] = await pool.query('SELECT s.*, c.nombre AS complex_nombre FROM subscriptions s JOIN complexes c ON c.id = s.complex_id WHERE s.id = ?', [subId]);
  if (!s) throw new HttpError(404, 'Suscripción no encontrada');
  if (s.estado === 'CANCELADA') throw new HttpError(409, 'La suscripción está cancelada');
  const [[p]] = periodId
    ? await pool.query("SELECT * FROM subscription_periods WHERE id = ? AND subscription_id = ? AND estado = 'PENDIENTE'", [periodId, s.id])
    : await pool.query("SELECT * FROM subscription_periods WHERE subscription_id = ? AND estado = 'PENDIENTE' ORDER BY periodo LIMIT 1", [s.id]);
  if (!p) throw new HttpError(409, 'No hay saldo pendiente para pagar');
  const saldo = r2(Number(p.importe) - Number(p.pagado));
  const [[prev]] = await pool.query('SELECT * FROM subscription_payment_orders WHERE period_id = ? AND importe = ? AND created_at > NOW() - INTERVAL 1 DAY ORDER BY id DESC LIMIT 1', [p.id, saldo]);
  if (prev?.init_point) return { order_id: prev.id, init_point: prev.init_point, periodo: p.periodo, importe: saldo, moneda: s.moneda };
  // external_reference: letters, digits, - and _ (max 64) → identifies subscription + period without trusting MP data
  const ref = `NL-S${s.id}-P${p.id}-${crypto.randomBytes(6).toString('hex')}`;
  const pref = await mp.createPreference({ title: `NodoLogístico · ${s.complex_nombre} · ${p.periodo}`, amount: saldo, currency: s.moneda, externalReference: ref });
  const [ins] = await pool.query(
    'INSERT INTO subscription_payment_orders (subscription_id, period_id, external_reference, preference_id, init_point, importe, created_by) VALUES (?,?,?,?,?,?,?)',
    [s.id, p.id, ref, pref.preference_id, pref.init_point, saldo, userId ?? null]);
  return { order_id: ins.insertId, init_point: pref.init_point, periodo: p.periodo, importe: saldo, moneda: s.moneda };
}

/** POST /admin/subscriptions/:id/payment-link { period_id? } */
export async function adminPaymentLink(req, res) {
  res.status(201).json(await paymentLink(req.params.id, req.body?.period_id, req.user.id));
}

/** POST /admin/subscriptions/run-check — runs the automatic control now (same job as the hourly one). */
export async function runCheck(_req, res) {
  res.json(await runDueCheck());
}

// ------------------------------------------------------------------ complex administrator: own subscription only

async function ownSub(complexId) {
  const [[s]] = await pool.query('SELECT * FROM subscriptions WHERE complex_id = ?', [complexId]);
  return s || null;
}

/** GET /subscription — the complex's own subscription (ADMIN_COMPLEJO). Never another complex's. */
export async function mine(req, res) {
  const s = await ownSub(req.complexId);
  if (!s) return res.json({ suscripcion: null });
  const [[periods], [payments], [[acc]]] = await Promise.all([
    pool.query('SELECT id, periodo, importe, pagado, vencimiento, estado FROM subscription_periods WHERE subscription_id = ? ORDER BY periodo DESC LIMIT 24', [s.id]),
    pool.query("SELECT importe, moneda, fecha, medio, estado, referencia FROM subscription_payments WHERE subscription_id = ? ORDER BY fecha DESC LIMIT 50", [s.id]),
    pool.query("SELECT estado FROM mp_accounts WHERE id = 1"),
  ]);
  const deuda = periods.filter((p) => p.estado === 'PENDIENTE').reduce((a, p) => a + Number(p.importe) - Number(p.pagado), 0);
  res.json({
    suscripcion: { plan: s.plan, importe_mensual: s.importe_mensual, moneda: s.moneda, dia_vencimiento: s.dia_vencimiento, estado: s.estado },
    deuda: r2(deuda), periods, payments, pago_online: acc?.estado === 'CONECTADA', contacto: await platformContact(),
  });
}

/** POST /subscription/pay { period_id? } — payment link of the complex's own oldest (or given) unpaid period. */
export async function payMine(req, res) {
  const s = await ownSub(req.complexId);
  if (!s) throw new HttpError(404, 'El complejo no tiene suscripción');
  res.status(201).json(await paymentLink(s.id, req.body?.period_id, req.user.id));
}

// ------------------------------------------------------------------ blocked complex: minimal access to pay

const PAY_TTL_MS = 15 * 60_000;
const payKey = () => crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update('subscription-pay-token').digest();
/** Token that ONLY allows asking for the payment link (it is not a session: authenticate() never accepts it). */
export function signPayToken(user) {
  const body = Buffer.from(JSON.stringify({ u: user.id, c: user.complex_id, sv: user.sesion_version ?? 0, exp: Date.now() + PAY_TTL_MS })).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', payKey()).update(body).digest('base64url')}`;
}
function verifyPayToken(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) throw new HttpError(401, 'Enlace de pago inválido');
  const expected = crypto.createHmac('sha256', payKey()).update(body).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) throw new HttpError(401, 'Enlace de pago inválido');
  const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!(p.exp > Date.now())) throw new HttpError(401, 'El enlace de pago venció: vuelva a ingresar');
  return p;
}

/** POST /public/subscription/pay { pago_token } — from the login modal of a complex blocked ONLY for debt. */
export async function publicPay(req, res) {
  const p = verifyPayToken(req.body?.pago_token);
  const [[u]] = await pool.query("SELECT id, activo, rol, complex_id, sesion_version FROM users WHERE id = ?", [p.u]);
  if (!u || !u.activo || u.rol !== 'ADMIN_COMPLEJO' || u.complex_id !== p.c || Number(u.sesion_version) !== Number(p.sv)) throw new HttpError(401, 'Enlace de pago inválido');
  const s = await ownSub(u.complex_id);
  if (!s) throw new HttpError(404, 'El complejo no tiene suscripción');
  res.status(201).json(await paymentLink(s.id, null, u.id));
}

// ------------------------------------------------------------------ Mercado Pago: configuration (SUPER_ADMIN)

export async function mpStatus(_req, res) { res.json(await mp.accountStatus()); }

/** POST /admin/mercadopago/connect → { url } of the official authorization page (state + optional PKCE). */
export async function mpConnect(req, res) {
  res.json({ url: await mp.startOAuth(req.user.id) });
}

/** GET /public/mercadopago/oauth/callback?code&state — browser redirect back from Mercado Pago. */
export async function mpCallback(req, res) {
  const back = `${String(process.env.PUBLIC_BASE_URL || process.env.CLIENT_ORIGIN || '').split(',')[0].replace(/\/+$/, '')}/super/suscripciones`;
  try {
    if (req.query.error) throw new HttpError(400, `Autorización rechazada en Mercado Pago (${String(req.query.error).slice(0, 60)})`);
    const r = await mp.finishOAuth(req.query.state, req.query.code);
    await pool.query(`INSERT INTO audit_log (user_id, entidad, entidad_id, accion, ip, detalle) VALUES (?, 'mercadopago', 1, 'VINCULACION', ?, ?)`,
      [r.userId, req.ip || null, JSON.stringify({ mp_user_id: r.mpUserId })]);
    res.redirect(302, `${back}?mp=ok`);
  } catch (e) {
    logEvent('warn', 'Mercado Pago: vinculación fallida', { error: e.message });
    res.redirect(302, `${back}?mp=error&detalle=${encodeURIComponent(String(e.message).slice(0, 160))}`);
  }
}

export async function mpRefresh(req, res) {
  await mp.refreshToken();
  await pool.query(`INSERT INTO audit_log (user_id, entidad, entidad_id, accion, ip) VALUES (?, 'mercadopago', 1, 'RENOVACION_TOKEN', ?)`, [req.user.id, req.ip || null]);
  res.json(await mp.accountStatus());
}

export async function mpUnlink(req, res) {
  if (!(await mp.unlink())) throw new HttpError(404, 'No hay una cuenta vinculada');
  await pool.query(`INSERT INTO audit_log (user_id, entidad, entidad_id, accion, ip, detalle) VALUES (?, 'mercadopago', 1, 'DESVINCULACION', ?, ?)`,
    [req.user.id, req.ip || null, JSON.stringify({ motivo: motivoOf(req.body) })]);
  res.json({ ok: true });
}

// ------------------------------------------------------------------ webhook + reconciliation

/**
 * POST /public/mercadopago/webhook. The body is only a hint: the payment is ALWAYS read from Mercado Pago with our
 * token, and matched to the order by external_reference (our own, created by us). Idempotent: one row per Mercado Pago
 * payment (mp_payment_id UNIQUE) whose state is updated on every notification; the period paid and the subscription
 * state are recomputed from the APPROVED payments only. Always answers 200 when handled (Mercado Pago retries otherwise).
 */
export async function webhook(req, res) {
  const type = String(req.body?.type || req.query.type || req.query.topic || '');
  const dataId = String(req.body?.data?.id || req.query['data.id'] || req.query.id || '');
  const firma = mp.verifySignature(req.headers, req.query['data.id'] || dataId);
  const dedup = `${type}:${dataId}:${req.body?.action || ''}:${req.headers['x-request-id'] || req.body?.id || ''}`.slice(0, 160);
  const [ev] = await pool.query('INSERT IGNORE INTO mp_webhook_events (dedup_key, topic, resource_id, firma_valida) VALUES (?,?,?,?)',
    [dedup, type.slice(0, 40), dataId.slice(0, 60), firma === null ? null : Number(firma)]);
  const eventId = ev.insertId;
  if (!eventId) return res.status(200).json({ ok: true, duplicado: true });
  const finish = async (resultado, detalle = null) => {
    await pool.query('UPDATE mp_webhook_events SET resultado = ?, detalle = ?, processed_at = CURRENT_TIMESTAMP WHERE id = ?', [resultado, detalle ? String(detalle).slice(0, 500) : null, eventId]);
  };
  if (firma === false) { await finish('FIRMA_INVALIDA'); return res.status(401).json({ error: 'Firma inválida' }); }
  if (!/payment/.test(type) || !/^\d+$/.test(dataId)) { await finish('IGNORADO', `tipo ${type}`); return res.status(200).json({ ok: true }); }
  try {
    const r = await reconcilePayment(dataId);
    await finish(r.resultado, r.detalle);
    res.status(200).json({ ok: true });
  } catch (e) {
    await finish('ERROR', e.message);
    logEvent('warn', 'Mercado Pago: error de conciliación', { payment_id: dataId, error: e.message });
    res.status(500).json({ error: 'No se pudo procesar' }); // Mercado Pago retries later
  }
}

/** Reads the payment from Mercado Pago and records / updates it. Exported for the tests and a manual "re-sync". */
export async function reconcilePayment(paymentId) {
  const pay = await mp.getPayment(paymentId);
  const ref = String(pay.external_reference || '');
  const [[order]] = await pool.query('SELECT * FROM subscription_payment_orders WHERE external_reference = ?', [ref]);
  if (!order) return { resultado: 'SIN_ORDEN', detalle: `external_reference ${ref.slice(0, 64) || '(vacía)'}` };
  const estado = mp.MP_STATUS[pay.status] || 'PENDIENTE';
  const [[acc]] = await pool.query('SELECT mp_user_id FROM mp_accounts WHERE id = 1');
  if (acc && pay.collector_id && String(pay.collector_id) !== String(acc.mp_user_id)) {
    return { resultado: 'COBRADOR_DISTINTO', detalle: `collector ${pay.collector_id}` };
  }
  const importe = r2(pay.transaction_amount);
  return withTransaction(async (conn) => {
    const [[s]] = await conn.query('SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [order.subscription_id]);
    if (pay.currency_id && pay.currency_id !== s.moneda) return { resultado: 'MONEDA_DISTINTA', detalle: pay.currency_id };
    const [[prev]] = await conn.query('SELECT id, estado FROM subscription_payments WHERE mp_payment_id = ? FOR UPDATE', [String(pay.id)]);
    if (prev) {
      if (prev.estado !== estado) {
        await conn.query('UPDATE subscription_payments SET estado = ?, mp_status = ?, mp_status_detail = ? WHERE id = ?', [estado, pay.status, pay.status_detail || null, prev.id]);
        await auditSub(conn, null, s.complex_id, s.id, 'PAGO_MP_ESTADO', { antes: prev.estado, despues: estado, detalle: { mp_payment_id: String(pay.id), status_detail: pay.status_detail } });
      }
    } else {
      await conn.query(
        `INSERT INTO subscription_payments (subscription_id, period_id, importe, moneda, fecha, medio, estado, referencia, mp_payment_id, mp_status, mp_status_detail)
         VALUES (?,?,?,?,?, 'MERCADO_PAGO', ?,?,?,?,?)`,
        [s.id, order.period_id, importe, pay.currency_id || s.moneda, new Date(pay.date_approved || pay.date_created || Date.now()), estado,
          order.external_reference, String(pay.id), pay.status, pay.status_detail || null]);
      await auditSub(conn, null, s.complex_id, s.id, 'PAGO_MP', { despues: estado, valorNuevo: { mp_payment_id: String(pay.id), importe, order_id: order.id } });
    }
    const ev = await evaluate(conn, s.id, { motivo: `Pago Mercado Pago ${pay.id} (${pay.status})` });
    return { resultado: estado, detalle: `suscripción ${s.id}: ${ev.antes} → ${ev.estado}` };
  });
}

// ------------------------------------------------------------------ platform contact (shown to blocked customers)

export async function getSettings(_req, res) {
  const [[c]] = await pool.query('SELECT contacto_nombre, contacto_email, contacto_whatsapp FROM platform_settings WHERE id = 1');
  res.json(c || {});
}
export async function putSettings(req, res) {
  const t = (v, n) => (String(v ?? '').trim().slice(0, n) || null);
  const email = t(req.body.contacto_email, 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Email inválido');
  const wa = t(req.body.contacto_whatsapp, 30);
  if (wa && !/^\+?\d[\d\s-]{6,}$/.test(wa)) throw new HttpError(400, 'WhatsApp inválido (solo números, con código de país)');
  await query('UPDATE platform_settings SET contacto_nombre = ?, contacto_email = ?, contacto_whatsapp = ? WHERE id = 1', [t(req.body.contacto_nombre, 120), email, wa]);
  res.json({ ok: true });
}

export { BLOCK_MESSAGES };
