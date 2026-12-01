import { round2 } from '../utils/items.js';

/**
 * SINGLE source of the cash-session figures (summary, closing, operational control, reviews, reports, API).
 * Each session is an independent unit: every figure is computed ONLY from its own sales, payments and
 * expenses (nothing is carried over from previous sessions).
 *
 *   ventas_total           Σ total of the session's sales (fully voided excluded)
 *   cobrado_total          Σ payments of the session, every method (sales + collections − refunds)
 *   cobrado_efectivo       Σ cash payments of the session
 *   gastos_total           Σ operating expenses paid from the drawer (cash_expenses)
 *
 *   recaudacion_esperada   = cobrado_total − gastos_total          ("ventas − gastos")
 *   efectivo_esperado      = monto_inicial + cobrado_efectivo − gastos_total   (cash that must be in the drawer)
 *   recaudacion_declarada  = efectivo_declarado − monto_inicial + (cobrado_total − cobrado_efectivo)
 *                            (cash counted at closing + non-cash methods, which are not counted physically)
 *   diferencia             = efectivo_declarado − efectivo_esperado  (= declarada − esperada)
 * Open sessions have no declared figures (null).
 */
export async function sessionTotals(db, sessionIds) {
  const ids = [...new Set(sessionIds.map(Number).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const [[sessions], [sales], [pays], [exps]] = await Promise.all([
    db.query('SELECT id, monto_inicial, efectivo_declarado, cerrada_at FROM cash_sessions WHERE id IN (?)', [ids]),
    db.query(
      `SELECT session_id, COUNT(*) AS cantidad, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(condicion <> 'CONTADO'), 0) AS a_cuenta,
              COALESCE(SUM((SELECT COALESCE(SUM(si.cantidad - si.cantidad_anulada), 0) FROM sale_items si WHERE si.sale_id = sales.id)), 0) AS unidades
         FROM sales WHERE session_id IN (?) AND estado <> 'ANULADA' GROUP BY session_id`, [ids]),
    db.query(
      `SELECT session_id, COALESCE(SUM(monto), 0) AS total, COALESCE(SUM(CASE WHEN metodo = 'EFECTIVO' THEN monto ELSE 0 END), 0) AS efectivo
         FROM payments WHERE session_id IN (?) GROUP BY session_id`, [ids]),
    db.query('SELECT cash_session_id, COUNT(*) AS cantidad, COALESCE(SUM(monto), 0) AS total FROM cash_expenses WHERE cash_session_id IN (?) GROUP BY cash_session_id', [ids]),
  ]);
  const S = new Map(sales.map((r) => [r.session_id, r]));
  const P = new Map(pays.map((r) => [r.session_id, r]));
  const E = new Map(exps.map((r) => [r.cash_session_id, r]));
  for (const s of sessions) {
    const v = S.get(s.id); const p = P.get(s.id); const e = E.get(s.id);
    const inicial = Number(s.monto_inicial) || 0;
    const cobrado = round2(Number(p?.total) || 0);
    const efectivo = round2(Number(p?.efectivo) || 0);
    const gastos = round2(Number(e?.total) || 0);
    const cerrada = s.cerrada_at !== null && s.efectivo_declarado !== null;
    const declaradoEf = cerrada ? round2(Number(s.efectivo_declarado)) : null;
    const efectivoEsperado = round2(inicial + efectivo - gastos);
    out.set(s.id, {
      ventas_cantidad: Number(v?.cantidad) || 0, ventas_total: round2(Number(v?.total) || 0), ventas_a_cuenta: Number(v?.a_cuenta) || 0,
      unidades: Number(v?.unidades) || 0,
      cobrado_total: cobrado, cobrado_efectivo: efectivo, cobrado_otros: round2(cobrado - efectivo),
      gastos_cantidad: Number(e?.cantidad) || 0, gastos_total: gastos,
      monto_inicial: round2(inicial),
      efectivo_esperado: efectivoEsperado,
      recaudacion_esperada: round2(cobrado - gastos),
      efectivo_declarado: declaradoEf,
      recaudacion_declarada: cerrada ? round2(declaradoEf - inicial + (cobrado - efectivo)) : null,
      diferencia: cerrada ? round2(declaradoEf - efectivoEsperado) : null,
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
    cobrado_total: t.cobrado_total,
  };
}
