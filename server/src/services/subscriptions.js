import { pool, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { logEvent } from '../utils/logger.js';

/**
 * Subscriptions of the complexes (tables in migration 028).
 *
 * States, never mixed:
 *   complexes.activo        administrative state, set only by the platform owner (never by the automatic process)
 *   subscriptions.estado    ACTIVA / PENDIENTE_PAGO / VENCIDA → computed from the periods;
 *                           SUSPENDIDA / CANCELADA → manual, never changed automatically
 *   subscription_payments   one row per payment, only APROBADO counts
 * Access = complexes.activo AND subscription not VENCIDA / SUSPENDIDA / CANCELADA. A complex without subscription keeps
 * working as before. So an automatic reactivation after a payment can never undo an administrative deactivation.
 *
 * The check runs (1) every hour in the backend (runDueCheck, MySQL GET_LOCK: one instance at a time),
 * (2) on every login of the complex (evaluateComplex), (3) after every payment change.
 */

export const MANUAL_STATES = new Set(['SUSPENDIDA', 'CANCELADA']);
export const BLOCKING_STATES = new Set(['VENCIDA', 'SUSPENDIDA', 'CANCELADA']);
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');

/** Local calendar date YYYY-MM-DD (the server's day; the VPS runs in the business time zone). */
export const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateStr = (v) => (v instanceof Date ? today(v) : String(v).slice(0, 10));
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00`); d.setDate(d.getDate() + n); return today(d); };

/** Billed months from the start month to the month of `hoy` (inclusive): [{ periodo, vencimiento }]. */
export function periodsUntil(sub, hoy) {
  const start = dateStr(sub.fecha_inicio);
  const [y0, m0] = start.split('-').map(Number);
  const [y1, m1] = hoy.split('-').map(Number);
  const out = [];
  for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? (y++, m = 1) : m++) {
    let venc = `${y}-${pad(m)}-${pad(sub.dia_vencimiento)}`;
    if (venc < start) venc = start; // first month started after its due day: due on the start date
    out.push({ periodo: `${y}-${pad(m)}`, vencimiento: venc });
    if (out.length > 600) break; // safety
  }
  return out;
}

/**
 * State of a subscription from its periods (pure). Manual states (SUSPENDIDA, CANCELADA) are kept.
 * VENCIDA  = some period with balance whose due date + grace days has passed
 * PENDIENTE_PAGO = some period with balance, still inside its term
 * ACTIVA   = nothing owed
 */
export function computeState(sub, periods, hoy) {
  if (MANUAL_STATES.has(sub.estado)) return sub.estado;
  const owed = periods.filter((p) => p.estado === 'PENDIENTE' && round2(p.importe) - round2(p.pagado) > 0);
  if (owed.some((p) => hoy > addDays(dateStr(p.vencimiento), Number(sub.dias_gracia) || 0))) return 'VENCIDA';
  return owed.length ? 'PENDIENTE_PAGO' : 'ACTIVA';
}

/** Why a complex cannot log in (pure). null = access allowed. */
export function accessBlock(complexActivo, subEstado) {
  if (!Number(complexActivo)) return 'INACTIVO';
  if (subEstado === 'SUSPENDIDA') return 'SUSPENDIDA';
  if (subEstado === 'CANCELADA') return 'CANCELADA';
  if (subEstado === 'VENCIDA') return 'DEUDA';
  return null;
}

const systemReq = { user: null, ip: null };
async function auditSub(conn, req, complexId, subId, accion, { antes = null, despues = null, valorAnterior = null, valorNuevo = null, detalle = null } = {}) {
  await conn.query(
    `INSERT INTO audit_log (complex_id, user_id, entidad, entidad_id, accion, estado_anterior, estado_nuevo, valor_anterior, valor_nuevo, ip, detalle)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [complexId, req?.user?.id ?? null, 'subscription', subId, accion, antes, despues,
      valorAnterior ? JSON.stringify(valorAnterior) : null, valorNuevo ? JSON.stringify(valorNuevo) : null,
      req?.ip ?? null, detalle ? JSON.stringify(detalle) : null]);
}
export { auditSub };

/**
 * Brings a subscription up to date inside `conn` (row locked): creates the missing periods (never twice: UNIQUE),
 * recomputes what each period has paid from the APPROVED payments, and the subscription state. Audits a state change.
 * Returns { sub, antes, estado }.
 */
export async function evaluate(conn, subId, { req = systemReq, hoy = today(), motivo = 'Control automático' } = {}) {
  const [[sub]] = await conn.query('SELECT * FROM subscriptions WHERE id = ? FOR UPDATE', [subId]);
  if (!sub) throw new HttpError(404, 'Suscripción no encontrada');
  if (sub.estado !== 'CANCELADA') {
    const rows = periodsUntil(sub, hoy).map((p) => [sub.id, p.periodo, sub.importe_mensual, p.vencimiento]);
    if (rows.length) await conn.query('INSERT IGNORE INTO subscription_periods (subscription_id, periodo, importe, vencimiento) VALUES ?', [rows]);
  }
  await conn.query(
    `UPDATE subscription_periods p
        SET p.pagado = (SELECT COALESCE(SUM(sp.importe), 0) FROM subscription_payments sp WHERE sp.period_id = p.id AND sp.estado = 'APROBADO'),
            p.estado = IF(p.estado = 'BONIFICADO', 'BONIFICADO',
                          IF((SELECT COALESCE(SUM(sp.importe), 0) FROM subscription_payments sp WHERE sp.period_id = p.id AND sp.estado = 'APROBADO') >= p.importe, 'PAGADO', 'PENDIENTE'))
      WHERE p.subscription_id = ?`, [sub.id]);
  const [periods] = await conn.query('SELECT * FROM subscription_periods WHERE subscription_id = ?', [sub.id]);
  const estado = computeState(sub, periods, hoy);
  if (estado !== sub.estado) {
    await conn.query('UPDATE subscriptions SET estado = ?, estado_desde = CURRENT_TIMESTAMP WHERE id = ?', [estado, sub.id]);
    await auditSub(conn, req, sub.complex_id, sub.id, 'CAMBIO_ESTADO', { antes: sub.estado, despues: estado, detalle: { motivo } });
    logEvent('info', 'Suscripción: cambio de estado', { complex_id: sub.complex_id, subscription_id: sub.id, antes: sub.estado, despues: estado, motivo });
  }
  return { sub: { ...sub, estado }, antes: sub.estado, estado };
}

/** Evaluates the subscription of a complex, if it has one (used at login). Returns its state or null. */
export async function evaluateComplex(complexId) {
  const [[s]] = await pool.query('SELECT id FROM subscriptions WHERE complex_id = ?', [complexId]);
  if (!s) return null;
  return (await withTransaction((conn) => evaluate(conn, s.id, { motivo: 'Control al iniciar sesión' }))).estado;
}

/**
 * Hourly job: every subscription not cancelled. GET_LOCK makes it single-run across processes/instances (PM2 reload,
 * a second instance): the one that does not get the lock skips this round.
 */
export async function runDueCheck() {
  const conn = await pool.getConnection();
  try {
    const [[{ got }]] = await conn.query("SELECT GET_LOCK('nodo_subscriptions_job', 0) AS got");
    if (!got) return { skipped: true };
    try {
      const [subs] = await conn.query("SELECT id FROM subscriptions WHERE estado <> 'CANCELADA'");
      let cambios = 0;
      for (const s of subs) {
        try {
          const r = await withTransaction((c) => evaluate(c, s.id));
          if (r.antes !== r.estado) cambios++;
        } catch (e) { logEvent('warn', 'Suscripción: error en el control automático', { subscription_id: s.id, error: e.message }); }
      }
      return { revisadas: subs.length, cambios };
    } finally { await conn.query("SELECT RELEASE_LOCK('nodo_subscriptions_job')"); }
  } finally { conn.release(); }
}

let timer = null;
/** Starts the hourly job (and one run shortly after startup). SUBSCRIPTIONS_JOB=0 disables it (e.g. tests). */
export function startSubscriptionJob() {
  if (process.env.SUBSCRIPTIONS_JOB === '0' || timer) return;
  const minutes = Math.max(5, Number(process.env.SUBSCRIPTIONS_JOB_MINUTES) || 60);
  const run = () => runDueCheck().catch((e) => logEvent('warn', 'Suscripciones: el control automático falló', { error: e.message }));
  setTimeout(run, 15_000).unref();
  timer = setInterval(run, minutes * 60_000);
  timer.unref();
}
export const stopSubscriptionJob = () => { clearInterval(timer); timer = null; };

/** Block state of a complex for login / every request (one cheap query). */
export async function blockOf(db, complexId) {
  const [[r]] = await db.query(
    `SELECT c.activo, s.estado FROM complexes c LEFT JOIN subscriptions s ON s.complex_id = c.id WHERE c.id = ?`, [complexId]);
  if (!r) return 'INACTIVO';
  return accessBlock(r.activo, r.estado);
}

/** Contact configured by the platform owner (platform_settings). Empty fields → null (never invented). */
export async function platformContact(db = pool) {
  const [[c]] = await db.query('SELECT contacto_nombre, contacto_email, contacto_whatsapp FROM platform_settings WHERE id = 1');
  if (!c || !(c.contacto_email || c.contacto_whatsapp)) return null;
  return { nombre: c.contacto_nombre, email: c.contacto_email, whatsapp: c.contacto_whatsapp };
}

export const BLOCK_MESSAGES = {
  DEUDA: 'No se registra el pago de la suscripción o la cuenta presenta deudas pendientes.',
  SUSPENDIDA: 'La suscripción del complejo está suspendida.',
  CANCELADA: 'La suscripción del complejo fue cancelada.',
  INACTIVO: 'El complejo se encuentra inactivo.',
};
