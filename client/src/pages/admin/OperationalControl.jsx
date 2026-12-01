import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, PageHeader } from '../../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';
import { ALERT_TONE, ReportsButton, SESSION_STATE, SessionBadge, debugControl, defaultPeriod } from './controlShared';

const FILTERS = ['desde', 'hasta', 'point_of_sale_id', 'register_id', 'estado', 'vendedor_id'];

/**
 * Control operativo → one row per CASH SESSION (unit of control; several per day are listed separately).
 * Figures of each session come only from that session (server: services/cashSession.js).
 * Filters live in the URL. Data: GET /controls/overview (KPIs, alerts, options) + GET /controls/sessions (grid).
 * Every administrator can view and review.
 */
export default function OperationalControl() {
  const [sp, setSp] = useSearchParams();
  const { user, activeComplex, selectComplex } = useAuth();
  const def = defaultPeriod();
  const f = Object.fromEntries(FILTERS.map((k) => [k, sp.get(k) || (k === 'desde' || k === 'hasta' ? def[k] : '')]));
  const ovParams = Object.fromEntries(Object.entries({ desde: f.desde, hasta: f.hasta, point_of_sale_id: f.point_of_sale_id, vendedor_id: f.vendedor_id }).filter(([, v]) => v));
  const ssParams = Object.fromEntries(Object.entries({ desde: f.desde, hasta: f.hasta, point_of_sale_id: f.point_of_sale_id, register_id: f.register_id, estado: f.estado }).filter(([, v]) => v));
  const ov = useApi('/controls/overview', { params: ovParams });
  const ss = useApi('/controls/sessions', { params: ssParams });
  const complexes = useApi('/admin/complexes', { skip: user.rol !== 'SUPER_ADMIN' });
  const nav = useNavigate();
  const set = (k) => (e) => {
    const next = new URLSearchParams(sp);
    if (e.target.value) next.set(k, e.target.value); else next.delete(k);
    if (k === 'point_of_sale_id') next.delete('register_id');
    setSp(next, { replace: true });
  };

  // Live: sales, expenses, closings and reviews change the figures (debounced reload)
  const t = useRef(null);
  useLiveEvents((ev) => {
    if (!['sale', 'transfer', 'control'].includes(ev.entity)) return;
    clearTimeout(t.current); t.current = setTimeout(() => { ov.reload(); ss.reload(); }, 1200);
  });
  useEffect(() => () => clearTimeout(t.current), []);

  const data = ov.data;
  const k = data?.kpis;
  const cajas = (data?.opciones.cajas || []).filter((c) => !f.point_of_sale_id || String(c.point_of_sale_id) === f.point_of_sale_id);
  const openSession = (id) => { debugControl('caja seleccionada en la grilla', { id }); nav(`/app/control-operativo/caja/${id}`); };
  if (ss.data) debugControl('grilla de cajas', { activas: ss.data.rows.filter((r) => !r.cerrada_at).map((r) => r.id), filas: ss.data.rows.length });

  return (
    <>
      <PageHeader title="Control operativo" subtitle="Cada caja se controla por separado: ventas, gastos y efectivo de esa sesión, sin arrastrar otras."
        actions={<ReportsButton params={{ desde: f.desde, hasta: f.hasta, ...(f.point_of_sale_id ? { point_of_sale_id: f.point_of_sale_id } : {}) }} />} />

      <div className="card mb-4 grid grid-cols-2 gap-3 p-3 sm:p-4 lg:grid-cols-7">
        <Field label="Complejo" className="col-span-2 lg:col-span-1">
          {user.rol === 'SUPER_ADMIN' ? (
            <select className="input" value={activeComplex?.id || ''} onChange={(e) => { const c = complexes.data?.find((x) => String(x.id) === e.target.value); if (c) { selectComplex(c); setSp(new URLSearchParams({ desde: f.desde, hasta: f.hasta }), { replace: true }); } }}>
              {complexes.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          ) : <input className="input" value={activeComplex?.nombre || ''} disabled aria-label="Complejo" />}
        </Field>
        <Field label="Desde"><input className="input" type="date" value={f.desde} max={f.hasta} onChange={set('desde')} /></Field>
        <Field label="Hasta"><input className="input" type="date" value={f.hasta} min={f.desde} onChange={set('hasta')} /></Field>
        <Field label="Punto de venta" className="col-span-2 lg:col-span-1">
          <select className="input" value={f.point_of_sale_id} onChange={set('point_of_sale_id')}>
            <option value="">Todos</option>
            {data?.opciones.puntos_venta.map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}{p.activo ? '' : ' (inactivo)'}</option>)}
          </select>
        </Field>
        <Field label="Caja">
          <select className="input" value={f.register_id} onChange={set('register_id')}>
            <option value="">Todas</option>
            {cajas.map((c) => <option key={c.id} value={c.id}>{c.pos_codigo} · {c.nombre}</option>)}
          </select>
        </Field>
        <Field label="Estado">
          <select className="input" value={f.estado} onChange={set('estado')}>
            <option value="">Todos</option>
            {Object.entries(SESSION_STATE).map(([key, v]) => <option key={key} value={key}>{v.label}</option>)}
          </select>
        </Field>
        <Field label="Vendedor (KPIs)" className="col-span-2 lg:col-span-1">
          <select className="input" value={f.vendedor_id} onChange={set('vendedor_id')}>
            <option value="">Todos</option>
            {data?.opciones.vendedores.map((u) => <option key={u.id} value={u.id}>{u.nombre} ({u.pos_codigo})</option>)}
          </select>
        </Field>
      </div>

      <ErrorBox error={ov.error || ss.error} />
      {ov.loading && !data ? <Loading /> : data && (
        <>
          {data.alertas.length > 0 && <Alerts alertas={data.alertas} onOpen={(pv) => nav(`/app/control-operativo/${pv}?desde=${f.desde}&hasta=${f.hasta}`)} />}

          <div className={`grid grid-cols-2 gap-2 transition-opacity sm:gap-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-7 ${ov.loading ? 'opacity-60' : ''}`}>
            <Kpi label="Ventas" value={fmtNum(k.ventas)} hint={`${fmtNum(k.unidades)} unidades`} />
            <Kpi label="Monto vendido" value={fmtMoney(k.importe)} />
            <Kpi label="Gastos de caja" value={fmtMoney(k.gastos)} hint="de las cajas cerradas" tone={k.gastos ? 'amber' : null} />
            <Kpi label="Cajas sin revisar" value={fmtNum(k.cajas_sin_revisar)} tone={k.cajas_sin_revisar ? 'amber' : 'emerald'} />
            <Kpi label="Pendiente de rendir" value={fmtMoney(k.importe_pendiente)} hint={`${fmtNum(k.mercaderia_pendiente)} u. · ${fmtNum(k.rendiciones_pendientes)} PV`} tone={k.importe_pendiente ? 'amber' : null} />
            <Kpi label="Diferencias monetarias" value={fmtMoney(k.diferencias_monto)} hint={`${fmtNum(k.pv_con_diferencia_monto)} punto(s) de venta`} tone={Math.abs(k.diferencias_monto) >= 0.01 ? 'rose' : 'emerald'} />
            <Kpi label="Diferencias de stock" value={`${fmtNum(k.diferencias_stock)} u.`} hint={`${fmtNum(k.pv_con_diferencia_stock)} punto(s) de venta`} tone={k.diferencias_stock ? 'rose' : 'emerald'} />
            <Kpi label="Pedidos al depósito" value={fmtNum(k.pedidos)} />
            <Kpi label="Stock asignado" value={fmtNum(k.stock_asignado)} hint="recibido en el período" />
            <Kpi label="Stock actual" value={fmtNum(k.stock_actual)} />
            <Kpi label="Revisiones aprobadas" value={fmtNum(k.revisiones.APROBADO)} tone={k.revisiones.APROBADO ? 'emerald' : null} />
            <Kpi label="Observadas / rechazadas" value={`${fmtNum(k.revisiones.OBSERVADO)} / ${fmtNum(k.revisiones.RECHAZADO)}`} tone={k.revisiones.OBSERVADO + k.revisiones.RECHAZADO ? 'amber' : null} />
            <Kpi label="Pendientes de revisión" value={fmtNum(k.revisiones.PENDIENTE_REVISION)} />
            <Kpi label="Puntos de venta" value={fmtNum(data.rows.length)} hint="resumen al pie" />
          </div>
        </>
      )}

      {/* Cash sessions: the unit of control */}
      <div className="mb-3 mt-6 flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-base font-semibold text-white sm:text-lg">Cajas</h2>
        {ss.data && (
          <p className="text-xs text-slate-400">{fmtNum(ss.data.totales.cajas)} cajas · ventas <span className="num text-slate-200">{fmtMoney(ss.data.totales.ventas)}</span> · gastos <span className="num text-slate-200">{fmtMoney(ss.data.totales.gastos)}</span>
            {' · '}diferencia <span className={`num ${Math.abs(ss.data.totales.diferencia) >= 0.01 ? 'text-rose-300' : 'text-slate-200'}`}>{fmtMoney(ss.data.totales.diferencia)}</span></p>
        )}
      </div>
      {ss.loading && !ss.data ? <Loading /> : !ss.data?.rows.length ? <Empty icon="store" title="Sin cajas para el filtro" /> : (
        <>
          <ul className="space-y-2 md:hidden">
            {ss.data.rows.map((r) => (
              <li key={r.id}>
                <Link to={`/app/control-operativo/caja/${r.id}`} className="card block p-3 transition-transform active:scale-[0.99]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-white">{r.pos_codigo} · {r.caja} <span className="num text-slate-500">#{r.id}</span></p>
                      <p className="truncate text-xs text-slate-500">{fmtDateTime(r.abierta_at)} → {r.cerrada_at ? fmtDateTime(r.cerrada_at) : 'abierta'}</p>
                    </div>
                    <SessionBadge estado={r.estado} parcial={r.revision_parcial} />
                  </div>
                  <dl className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 text-xs">
                    <Cell k="Ventas" v={fmtMoney(r.ventas_total)} /><Cell k="Gastos" v={fmtMoney(r.gastos_total)} /><Cell k="Esperada" v={fmtMoney(r.recaudacion_esperada)} />
                    <Cell k="Declarada" v={r.recaudacion_declarada === null ? '—' : fmtMoney(r.recaudacion_declarada)} />
                    <Cell k="Diferencia" v={r.diferencia === null ? '—' : fmtMoney(r.diferencia)} bad={Math.abs(r.diferencia || 0) >= 0.01} />
                    <Cell k="Revisor" v={r.revisor || '—'} />
                  </dl>
                </Link>
              </li>
            ))}
          </ul>
          <div className="table-wrap hidden md:block">
            <table className="tbl min-w-[1040px] [&_td]:px-3 [&_th]:px-3">
              <thead>
                <tr>
                  <th>Caja</th><th>Apertura</th><th>Cierre</th><th className="text-right">Ventas</th><th className="text-right">Gastos</th>
                  <th className="text-right">Recaud. esperada</th><th className="text-right">Recaud. declarada</th><th className="text-right">Diferencia</th>
                  <th>Estado</th><th>Revisor</th>
                </tr>
              </thead>
              <tbody>
                {ss.data.rows.map((r) => (
                  <tr key={r.id} className="cursor-pointer" onClick={() => openSession(r.id)}>
                    <td><Link to={`/app/control-operativo/caja/${r.id}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap font-medium text-white hover:text-brand-300">{r.caja} <span className="num text-slate-500">#{r.id}</span></Link>
                      <span className="block whitespace-nowrap text-xs text-slate-500">{r.pos_codigo}</span></td>
                    <td className="whitespace-nowrap text-xs text-slate-400">{fmtDateTime(r.abierta_at)}<span className="block max-w-[140px] truncate text-slate-500">{r.abierta_por}</span></td>
                    <td className="whitespace-nowrap text-xs text-slate-400">{r.cerrada_at ? <>{fmtDateTime(r.cerrada_at)}<span className="block max-w-[140px] truncate text-slate-500">{r.cerrada_por}</span></> : <Badge tone="sky">Abierta</Badge>}</td>
                    <td className="num text-right">{fmtMoney(r.ventas_total)}<span className="block text-xs text-slate-500">{fmtNum(r.ventas_cantidad)} ventas</span></td>
                    <td className={`num text-right ${r.gastos_total ? 'text-amber-200' : 'text-slate-500'}`}>{fmtMoney(r.gastos_total)}</td>
                    <td className="num text-right">{fmtMoney(r.recaudacion_esperada)}</td>
                    <td className="num text-right">{r.recaudacion_declarada === null ? '—' : fmtMoney(r.recaudacion_declarada)}</td>
                    <td className={`num text-right ${Math.abs(r.diferencia || 0) >= 0.01 ? 'font-semibold text-rose-300' : 'text-slate-500'}`}>{r.diferencia === null ? '—' : `${r.diferencia > 0 ? '+' : ''}${fmtMoney(r.diferencia)}`}</td>
                    <td><SessionBadge estado={r.estado} parcial={r.revision_parcial} /></td>
                    <td className="max-w-[150px] text-xs text-slate-400">{r.revisor ? <>{r.revisor}<span className="block text-slate-500">{fmtDateTime(r.fecha_revision)}</span></> : r.rendida_por_periodo ? <span className="whitespace-nowrap">Por período</span> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ss.data.rows.length >= 2000 && <p className="mt-2 text-xs text-slate-500">Se muestran las 2000 cajas más recientes: acotá el período.</p>}
        </>
      )}

      {/* Per-PV summary (stock, orders, physical counts): links to the PV detail */}
      {data && (
        <section className="mt-8">
          <h2 className="mb-3 text-base font-semibold text-white sm:text-lg">Resumen por punto de venta</h2>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {data.rows.map((r) => (
              <li key={r.point_of_sale_id}>
                <Link to={`/app/control-operativo/${r.point_of_sale_id}?desde=${f.desde}&hasta=${f.hasta}`} className="card flex items-center justify-between gap-3 p-3 hover:border-white/15">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-white">{r.codigo} · {r.nombre}</span>
                    <span className="block truncate text-xs text-slate-500">{fmtNum(r.ventas)} ventas · {fmtMoney(r.importe)} · stock {fmtNum(r.stock_actual)}</span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1 text-xs">
                    {r.cajas_sin_revisar > 0 && <Badge tone="amber">{r.cajas_sin_revisar} sin revisar</Badge>}
                    {Math.abs(r.diferencia_monto) >= 0.01 && <Badge tone="rose">{fmtMoney(r.diferencia_monto)}</Badge>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const TONE = { amber: 'text-amber-200', rose: 'text-rose-300', emerald: 'text-emerald-300' };
function Kpi({ label, value, hint, tone }) {
  return (
    <div className="card p-3 sm:p-4">
      <p className="text-[11px] font-medium uppercase leading-tight tracking-wider text-slate-400">{label}</p>
      <p className={`num mt-1.5 whitespace-nowrap text-[15px] font-semibold leading-tight sm:text-lg ${TONE[tone] || 'text-white'}`}>{value}</p>
      {hint && <p className="mt-0.5 truncate text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

const Cell = ({ k, v, bad }) => (
  <div className="min-w-0"><dt className="truncate text-[10px] uppercase tracking-wider text-slate-500">{k}</dt>
    <dd className={`num truncate ${bad ? 'font-semibold text-rose-300' : 'text-slate-200'}`}>{v}</dd></div>
);

/** Automatic alerts (differences, sessions without review, days without review, sales not settled). */
function Alerts({ alertas, onOpen }) {
  const [all, setAll] = useState(false);
  const altas = alertas.filter((a) => a.severidad === 'alta').length;
  const shown = all ? alertas : alertas.slice(0, 5);
  return (
    <section className="card mb-4 p-3 sm:p-4" aria-label="Alertas">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white"><Icon name="alert" className="h-4 w-4 text-amber-300" />Alertas</h2>
        <span className="flex gap-1.5">{altas > 0 && <Badge tone="rose">{altas} con diferencias</Badge>}<Badge>{alertas.length}</Badge></span>
      </div>
      <ul className="space-y-1.5">
        {shown.map((a, i) => (
          <li key={i}>
            <button type="button" onClick={() => onOpen(a.point_of_sale_id)} className={`flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm ${ALERT_TONE[a.severidad]}`}>
              <span className="min-w-0"><span className="font-medium">{a.pv}</span> · {a.mensaje}</span>
              <Icon name="arrow" className="mt-0.5 h-4 w-4 shrink-0 opacity-60" />
            </button>
          </li>
        ))}
      </ul>
      {alertas.length > 5 && <button type="button" className="mt-2 text-xs text-brand-400 hover:text-brand-300" onClick={() => setAll(!all)}>{all ? 'Ver menos' : `Ver las ${alertas.length} alertas`}</button>}
    </section>
  );
}
