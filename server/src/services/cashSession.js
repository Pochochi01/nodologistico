import { round2 } from '../utils/items.js';

/**
 * Cash-drawer movement types and their sign in the expected balance. A new kind of movement only needs an entry
 * here (and its source in sessionTotals): every screen, closing, report and audit uses calculateCashBalance.
 */
export const CASH_FLOWS = [
  { key: 'saldo_inicial', label: 'Saldo inicial', sign: +1 },
  { key: 'ventas_efectivo', label: 'Ventas en efectivo', sign: +1 },
  { key: 'ingresos', label: 'Ingresos de caja', sign: +1 },
  { key: 'gastos', label: 'Gastos', sign: -1 },
  { key: 'retiros', label: 'Retiros', sign: -1 },
];

/** Saldo esperado = saldo inicial + ventas en efectivo + ingresos − gastos − retiros (pure, no DB). */
export function calculateExpectedClosingBalance(f = {}) {
  return round2(CASH_FLOWS.reduce((a, c) => a + c.sign * (Number(f[c.key]) || 0), 0));
}

/** Closing state from the difference (contado − esperado). */
export function closingState(diferencia) {
  if (diferencia === null || diferencia === undefined) return null;
  if (Math.abs(diferencia) < 0.005) return 'CUADRADO';
  return diferencia > 0 ? 'SOBRANTE' : 'FALTANTE';
}
export const CLOSING_LABELS = { CUADRADO: 'Cierre cuadrado', SOBRANTE: 'Sobrante de caja', FALTANTE: 'Faltante de caja' };

/**
 * Full cash balance of a session (pure): every flow, the expected balance and — when the counted cash is known —
 * the difference (contado − esperado) and its state. contado = null → open session (no difference yet).
 */
export function calculateCashBalance(f = {}, contado = null) {
  const flows = Object.fromEntries(CASH_FLOWS.map((c) => [c.key, round2(Number(f[c.key]) || 0)]));
  const saldo_esperado = calculateExpectedClosingBalance(flows);
  const saldo_contado = contado === null || contado === undefined ? null : round2(Number(contado));
  const diferencia = saldo_contado === null ? null : round2(saldo_contado - saldo_esperado);
  return { ...flows, saldo_esperado, saldo_contado, diferencia, estado_cierre: closingState(diferencia) };
}

/**
 * SINGLE source of the cash-session figures (summary, closing, operational control, reviews, reports, API).
 * Each session is an independent unit: every figure is computed ONLY from its own sales, payments, expenses
 * and cash movements (nothing is carried over from previous sessions).
 *
 *   ventas_total           Σ total of the session's sales (fully voided excluded)
 *   cobrado_total          Σ payments of the session, every method (sales + collections − refunds)
 *   cobrado_efectivo       Σ cash payments of the session (= "ventas en efectivo" of the drawer)
 *   gastos_total           Σ operating expenses paid from the drawer (cash_expenses)
 *   ingresos_total / retiros_total   Σ manual cash movements (cash_movements)
 *
 *   efectivo_esperado      = calculateExpectedClosingBalance (saldo inicial + efectivo + ingresos − gastos − retiros)
 *   recaudacion_esperada   = cobrado_total − gastos_total          (money produced by the session: "ventas − gastos")
 *   recaudacion_declarada  = contado − inicial − ingresos + retiros + (cobrado_total − cobrado_efectivo)
 *   diferencia             = contado − efectivo_esperado  (= declarada − esperada)
 * Open sessions have no declared figures (null).
 */
export async function sessionTotals(db, sessionIds) {
  const ids = [...new Set(sessionIds.map(Number).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const [[sessions], [sales], [pays], [exps], [movs]] = await Promise.all([
    db.query('SELECT id, monto_inicial, efectivo_declarado, cerrada_at FROM cash_sessions WHERE id IN (?)', [ids]),
    db.query(
      `SELECT session_id, COUNT(*) AS cantidad, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(condicion <> 'CONTADO'), 0) AS a_cuenta,
              COALESCE(SUM((SELECT COALESCE(SUM(si.cantidad - si.cantidad_anulada), 0) FROM sale_items si WHERE si.sale_id = sales.id)), 0) AS unidades
         FROM sales WHERE session_id IN (?) AND estado <> 'ANULADA' GROUP BY session_id`, [ids]),
    db.query(
      `SELECT session_id, COALESCE(SUM(monto), 0) AS total, COALESCE(SUM(CASE WHEN metodo = 'EFECTIVO' THEN monto ELSE 0 END), 0) AS efectivo
         FROM payments WHERE session_id IN (?) GROUP BY session_id`, [ids]),
    db.query('SELECT cash_session_id, COUNT(*) AS cantidad, COALESCE(SUM(monto), 0) AS total FROM cash_expenses WHERE cash_session_id IN (?) GROUP BY cash_session_id', [ids]),
    db.query(
      `SELECT cash_session_id, COALESCE(SUM(CASE WHEN tipo = 'INGRESO' THEN monto ELSE 0 END), 0) AS ingresos,
              COALESCE(SUM(CASE WHEN tipo = 'RETIRO' THEN monto ELSE 0 END), 0) AS retiros, COUNT(*) AS cantidad
         FROM cash_movements WHERE cash_session_id IN (?) GROUP BY cash_session_id`, [ids]),
  ]);
  const S = new Map(sales.map((r) => [r.session_id, r]));
  const P = new Map(pays.map((r) => [r.session_id, r]));
  const E = new Map(exps.map((r) => [r.cash_session_id, r]));
  const M = new Map(movs.map((r) => [r.cash_session_id, r]));
  for (const s of sessions) {
    const v = S.get(s.id); const p = P.get(s.id); const e = E.get(s.id); const m = M.get(s.id);
    const cobrado = round2(Number(p?.total) || 0);
    const cerrada = s.cerrada_at !== null && s.efectivo_declarado !== null;
    const bal = calculateCashBalance({
      saldo_inicial: s.monto_inicial, ventas_efectivo: p?.efectivo, ingresos: m?.ingresos, gastos: e?.total, retiros: m?.retiros,
    }, cerrada ? s.efectivo_declarado : null);
    out.set(s.id, {
      ventas_cantidad: Number(v?.cantidad) || 0, ventas_total: round2(Number(v?.total) || 0), ventas_a_cuenta: Number(v?.a_cuenta) || 0,
      unidades: Number(v?.unidades) || 0,
      cobrado_total: cobrado, cobrado_efectivo: bal.ventas_efectivo, cobrado_otros: round2(cobrado - bal.ventas_efectivo),
      gastos_cantidad: Number(e?.cantidad) || 0, gastos_total: bal.gastos,
      movimientos_cantidad: Number(m?.cantidad) || 0, ingresos_total: bal.ingresos, retiros_total: bal.retiros,
      monto_inicial: bal.saldo_inicial,
      efectivo_esperado: bal.saldo_esperado,
      recaudacion_esperada: round2(cobrado - bal.gastos),
      efectivo_declarado: bal.saldo_contado,
      recaudacion_declarada: cerrada ? round2(bal.saldo_contado - bal.saldo_inicial - bal.ingresos + bal.retiros + (cobrado - bal.ventas_efectivo)) : null,
      diferencia: bal.diferencia,
      estado_cierre: bal.estado_cierre,
      balance: bal,
    });
  }
  return out;
}

/** Totals of one session (see sessionTotals). */
export async function sessionTotal(db, sessionId) {
  return (await sessionTotals(db, [sessionId])).get(Number(sessionId)) || null;
}

/** Cash-register summary (POS screen and closing): session row + payments by method + sales + expenses + figures. */
export async function sessionSummary(db, sessionId) {
  const [[[s]], [porMetodo], [[ventas]], t] = await Promise.all([
    db.query('SELECT * FROM cash_sessions WHERE id = ?', [sessionId]),
    db.query('SELECT metodo, concepto, COUNT(*) AS operaciones, SUM(monto) AS monto FROM payments WHERE session_id = ? GROUP BY metodo, concepto ORDER BY metodo', [sessionId]),
    db.query(`SELECT COUNT(*) AS cantidad, COALESCE(SUM(total),0) AS total, COALESCE(SUM(condicion <> 'CONTADO'),0) AS a_cuenta FROM sales WHERE session_id = ? AND estado <> 'ANULADA'`, [sessionId]),
    sessionTotal(db, sessionId),
  ]);
  return {
    ...s, porMetodo, ventas,
    gastos: { cantidad: t.gastos_cantidad, total: t.gastos_total },
    efectivo_esperado: t.efectivo_esperado, recaudacion_esperada: t.recaudacion_esperada,
    cobrado_total: t.cobrado_total, cobrado_efectivo: t.cobrado_efectivo,
    ingresos_total: t.ingresos_total, retiros_total: t.retiros_total, movimientos_cantidad: t.movimientos_cantidad,
    balance: t.balance,
  };
}
