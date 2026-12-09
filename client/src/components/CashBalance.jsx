import { fmtMoney } from '../utils/format';

/**
 * Resumen financiero de una caja (apertura → cierre). Misma fórmula que el servidor (services/cashSession.js):
 *   Saldo esperado = saldo inicial + ventas en efectivo + ingresos − gastos − retiros
 *   Diferencia     = saldo contado − saldo esperado   (> 0 sobrante · < 0 faltante · 0 cuadrado)
 * `contado` puede venir del cierre ya hecho o de lo que el usuario está tipeando (vista previa en vivo).
 */
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function closingState(dif) {
  if (dif === null || dif === undefined || Number.isNaN(dif)) return null;
  if (Math.abs(dif) < 0.005) return 'CUADRADO';
  return dif > 0 ? 'SOBRANTE' : 'FALTANTE';
}

export const CLOSING = {
  CUADRADO: { label: 'Cierre cuadrado', box: 'border-emerald-400/40 bg-emerald-400/10', text: 'text-emerald-300' },
  FALTANTE: { label: 'Faltante de caja', box: 'border-rose-400/40 bg-rose-500/10', text: 'text-rose-300' },
  SOBRANTE: { label: 'Sobrante de caja', box: 'border-sky-400/40 bg-sky-400/10', text: 'text-sky-300' },
};

/** Normaliza el resumen de sesión de la API (sessionSummary / sessionTotal) a las 5 partidas de la fórmula. */
export function balanceOf(s) {
  const b = s?.balance;
  return {
    saldo_inicial: round2(b?.saldo_inicial ?? s?.monto_inicial),
    ventas_efectivo: round2(b?.ventas_efectivo ?? s?.cobrado_efectivo),
    ingresos: round2(b?.ingresos ?? s?.ingresos_total),
    gastos: round2(b?.gastos ?? s?.gastos_total ?? s?.gastos?.total),
    retiros: round2(b?.retiros ?? s?.retiros_total),
    saldo_esperado: round2(b?.saldo_esperado ?? s?.efectivo_esperado),
  };
}

export default function CashBalance({ session, contado = null }) {
  const b = balanceOf(session);
  const hasCount = contado !== null && contado !== undefined && contado !== '' && !Number.isNaN(Number(contado));
  const counted = hasCount ? round2(contado) : null;
  const dif = hasCount ? round2(counted - b.saldo_esperado) : null;
  const st = CLOSING[closingState(dif)];
  const rows = [
    ['Saldo inicial', b.saldo_inicial, '+', 'text-white'],
    ['Ventas en efectivo', b.ventas_efectivo, '+', 'text-white'],
    ['Ingresos', b.ingresos, '+', 'text-white'],
    ['Gastos', b.gastos, '−', 'text-rose-300'],
    ['Retiros', b.retiros, '−', 'text-rose-300'],
  ];
  return (
    <div className="space-y-3">
      <dl className="divide-y divide-white/5 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02] text-sm">
        {rows.map(([k, v, sign, tone]) => (
          <div key={k} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <dt className="text-slate-400"><span className="mr-2 inline-block w-3 text-center text-slate-500" aria-hidden>{sign}</span>{k}</dt>
            <dd className={`num text-right ${tone}`}>{fmtMoney(v)}</dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 bg-brand-400/5 px-4 py-3">
          <dt className="font-semibold text-white"><span className="mr-2 inline-block w-3 text-center text-slate-500" aria-hidden>=</span>Saldo esperado</dt>
          <dd className="num text-right text-lg font-semibold text-brand-300">{fmtMoney(b.saldo_esperado)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <dt className="text-slate-400"><span className="mr-2 inline-block w-3" aria-hidden />Saldo contado</dt>
          <dd className="num text-right text-white">{hasCount ? fmtMoney(counted) : '—'}</dd>
        </div>
      </dl>
      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-3 ${st ? st.box : 'border-white/10 bg-white/[0.02]'}`} aria-live="polite">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">Diferencia</p>
          <p className={`text-sm font-semibold ${st ? st.text : 'text-slate-400'}`}>{st ? st.label : 'Ingresá el efectivo contado'}</p>
        </div>
        <p className={`num text-xl font-bold ${st ? st.text : 'text-slate-500'}`}>{dif === null ? '—' : `${dif > 0 ? '+' : ''}${fmtMoney(dif)}`}</p>
      </div>
    </div>
  );
}
