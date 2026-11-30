import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, PageHeader } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';
import { ALERT_TONE, Light, RENDICION, REVISION, ReportsButton, RevisionBadge, defaultPeriod } from './controlShared';

const FILTERS = ['desde', 'hasta', 'point_of_sale_id', 'estado_rendicion', 'estado_revision', 'vendedor_id'];

/**
 * Control operativo → dashboard global de rendiciones de los puntos de venta (administrador).
 * Filters live in the URL (shareable, and the detail keeps the period). Figures: GET /controls/overview.
 */
export default function OperationalControl() {
  const [sp, setSp] = useSearchParams();
  const def = defaultPeriod();
  const f = Object.fromEntries(FILTERS.map((k) => [k, sp.get(k) || (k === 'desde' || k === 'hasta' ? def[k] : '')]));
  const params = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
  const { data, loading, error, reload } = useApi('/controls/overview', { params });
  const nav = useNavigate();
  const set = (k) => (e) => { const next = new URLSearchParams(sp); if (e.target.value) next.set(k, e.target.value); else next.delete(k); setSp(next, { replace: true }); };

  // Live: sales, cash closings, transfers and reviews change the figures (debounced reload)
  const t = useRef(null);
  useLiveEvents((ev) => {
    if (!['sale', 'transfer', 'control'].includes(ev.entity)) return;
    clearTimeout(t.current); t.current = setTimeout(reload, 1200);
  });
  useEffect(() => () => clearTimeout(t.current), []);

  const k = data?.kpis;
  const periodQs = `desde=${f.desde}&hasta=${f.hasta}`;
  const open = (id) => nav(`/app/control-operativo/${id}?${periodQs}`);

  return (
    <>
      <PageHeader title="Control operativo" subtitle="Rendiciones, diferencias y revisiones de todos los puntos de venta."
        actions={<ReportsButton params={{ desde: f.desde, hasta: f.hasta, ...(f.point_of_sale_id ? { point_of_sale_id: f.point_of_sale_id } : {}) }} />} />

      <div className="card mb-4 grid grid-cols-2 gap-3 p-3 sm:p-4 lg:grid-cols-6">
        <Field label="Desde"><input className="input" type="date" value={f.desde} max={f.hasta} onChange={set('desde')} /></Field>
        <Field label="Hasta"><input className="input" type="date" value={f.hasta} min={f.desde} onChange={set('hasta')} /></Field>
        <Field label="Punto de venta" className="col-span-2 lg:col-span-1">
          <select className="input" value={f.point_of_sale_id} onChange={set('point_of_sale_id')}>
            <option value="">Todos</option>
            {data?.opciones.puntos_venta.map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}{p.activo ? '' : ' (inactivo)'}</option>)}
          </select>
        </Field>
        <Field label="Rendición">
          <select className="input" value={f.estado_rendicion} onChange={set('estado_rendicion')}>
            <option value="">Todas</option>
            {Object.entries(RENDICION).map(([key, v]) => <option key={key} value={key}>{v.label}</option>)}
          </select>
        </Field>
        <Field label="Revisión">
          <select className="input" value={f.estado_revision} onChange={set('estado_revision')}>
            <option value="">Todas</option>
            {Object.entries(REVISION).map(([key, v]) => <option key={key} value={key}>{v.label}</option>)}
          </select>
        </Field>
        <Field label="Vendedor" className="col-span-2 lg:col-span-1">
          <select className="input" value={f.vendedor_id} onChange={set('vendedor_id')}>
            <option value="">Todos</option>
            {data?.opciones.vendedores.map((u) => <option key={u.id} value={u.id}>{u.nombre} ({u.pos_codigo})</option>)}
          </select>
        </Field>
      </div>

      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && (
        <>
          {data.alertas.length > 0 && <Alerts alertas={data.alertas} onOpen={open} />}

          <div className={`grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-4 xl:grid-cols-6 ${loading ? 'opacity-60' : ''} transition-opacity`}>
            <Kpi label="Ventas" value={fmtNum(k.ventas)} />
            <Kpi label="Monto vendido" value={fmtMoney(k.importe)} />
            <Kpi label="Pedidos al depósito" value={fmtNum(k.pedidos)} />
            <Kpi label="Productos vendidos" value={fmtNum(k.unidades)} hint="unidades" />
            <Kpi label="Stock asignado" value={fmtNum(k.stock_asignado)} hint="recibido en el período" />
            <Kpi label="Stock actual" value={fmtNum(k.stock_actual)} />
            <Kpi label="Mercadería pendiente de rendir" value={fmtNum(k.mercaderia_pendiente)} hint={`${fmtMoney(k.importe_pendiente)} en ventas`} tone={k.mercaderia_pendiente ? 'amber' : null} />
            <Kpi label="Rendiciones pendientes" value={fmtNum(k.rendiciones_pendientes)} hint="puntos de venta" tone={k.rendiciones_pendientes ? 'amber' : null} />
            <Kpi label="Rendiciones observadas" value={fmtNum(k.revisiones.OBSERVADO + k.revisiones.RECHAZADO)} hint={`${fmtNum(k.revisiones.RECHAZADO)} rechazadas`} tone={k.revisiones.OBSERVADO + k.revisiones.RECHAZADO ? 'amber' : null} />
            <Kpi label="Rendiciones aprobadas" value={fmtNum(k.revisiones.APROBADO)} tone={k.revisiones.APROBADO ? 'emerald' : null} />
            <Kpi label="Diferencias de stock" value={`${fmtNum(k.diferencias_stock)} u.`} hint={`${fmtNum(k.pv_con_diferencia_stock)} punto(s) de venta`} tone={k.diferencias_stock ? 'rose' : 'emerald'} />
            <Kpi label="Diferencias monetarias" value={fmtMoney(k.diferencias_monto)} hint={`${fmtNum(k.pv_con_diferencia_monto)} punto(s) de venta`} tone={Math.abs(k.diferencias_monto) >= 0.01 ? 'rose' : 'emerald'} />
          </div>

          <div className="mb-3 mt-6 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-white sm:text-lg">Puntos de venta</h2>
            <div className="flex flex-wrap gap-3 text-xs">
              {['verde', 'amarillo', 'rojo'].map((s) => <Light key={s} value={s} withLabel />)}
            </div>
          </div>
          {data.rows.length === 0 ? <Empty icon="store" title="Sin puntos de venta para el filtro" /> : (
            <>
              {/* Phones: cards */}
              <ul className="space-y-2 md:hidden">
                {data.rows.map((r) => (
                  <li key={r.point_of_sale_id}>
                    <Link to={`/app/control-operativo/${r.point_of_sale_id}?${periodQs}`} className="card block p-3 active:scale-[0.99] transition-transform">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 font-medium text-white"><Light value={r.semaforo} /><span className="truncate">{r.codigo} · {r.nombre}</span></p>
                          <p className="truncate text-xs text-slate-500">{r.responsables || 'Sin responsable'}</p>
                        </div>
                        <RevisionBadge estado={r.estado_revision} />
                      </div>
                      <dl className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 text-xs">
                        <Cell k="Ventas" v={fmtNum(r.ventas)} /><Cell k="Importe" v={fmtMoney(r.importe)} /><Cell k="Unidades" v={fmtNum(r.unidades)} />
                        <Cell k="Asignado" v={fmtNum(r.stock_asignado)} /><Cell k="Actual" v={fmtNum(r.stock_actual)} />
                        <Cell k="Dif. stock" v={fmtNum(r.diferencia_stock)} bad={r.diferencia_stock !== 0} />
                        <Cell k="Pend. rendir" v={fmtMoney(r.pendiente_importe)} bad={r.pendiente_importe > 0} warn />
                        <Cell k="Dif. dinero" v={fmtMoney(r.diferencia_monto)} bad={Math.abs(r.diferencia_monto) >= 0.01} />
                        <Cell k="Últ. revisión" v={r.ultima_revision ? fmtDate(r.ultima_revision.fecha) : '—'} />
                      </dl>
                    </Link>
                  </li>
                ))}
              </ul>
              {/* Tablet / desktop: table */}
              <div className="table-wrap hidden md:block">
                <table className="tbl min-w-[960px]">
                  <thead>
                    <tr>
                      <th className="w-8" /><th>Punto de venta / responsable</th><th className="text-right">Ventas</th><th className="text-right">Importe</th>
                      <th className="text-right">Productos</th><th className="text-right">Stock asignado</th><th className="text-right">Stock actual</th>
                      <th className="text-right">Dif. stock</th><th className="text-right">Rendición pendiente</th><th>Última revisión</th><th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.point_of_sale_id} className="cursor-pointer" onClick={() => open(r.point_of_sale_id)}>
                        <td><Light value={r.semaforo} /></td>
                        <td><Link to={`/app/control-operativo/${r.point_of_sale_id}?${periodQs}`} className="whitespace-nowrap font-medium text-white hover:text-brand-300" onClick={(e) => e.stopPropagation()}>{r.codigo} · {r.nombre}</Link>
                          {!r.activo && <span className="ml-2 text-xs text-slate-500">inactivo</span>}
                          <span className="block max-w-[240px] truncate text-xs text-slate-500" title={r.responsables || ''}>{r.responsables || 'Sin responsable'}</span></td>
                        <td className="num text-right">{fmtNum(r.ventas)}</td>
                        <td className="num text-right">{fmtMoney(r.importe)}</td>
                        <td className="num text-right">{fmtNum(r.unidades)}</td>
                        <td className="num text-right text-slate-300">{fmtNum(r.stock_asignado)}</td>
                        <td className="num text-right text-slate-300">{fmtNum(r.stock_actual)}</td>
                        <td className={`num text-right ${r.diferencia_stock ? 'font-semibold text-rose-300' : 'text-slate-500'}`}>{r.diferencia_stock > 0 ? '+' : ''}{fmtNum(r.diferencia_stock)}</td>
                        <td className={`num text-right ${r.pendiente_importe > 0 ? 'text-amber-200' : 'text-slate-500'}`}>{fmtMoney(r.pendiente_importe)}
                          {Math.abs(r.diferencia_monto) >= 0.01 && <span className="block text-xs text-rose-300">caja {r.diferencia_monto > 0 ? '+' : ''}{fmtMoney(r.diferencia_monto)}</span>}</td>
                        <td className="whitespace-nowrap text-xs text-slate-400">{r.ultima_revision ? <>{fmtDateTime(r.ultima_revision.fecha)}<span className="block text-slate-500">{r.ultima_revision.administrador}</span></> : 'Nunca'}</td>
                        <td><RevisionBadge estado={r.estado_revision} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}

const TONE = { amber: 'text-amber-200', rose: 'text-rose-300', emerald: 'text-emerald-300' };
function Kpi({ label, value, hint, tone }) {
  return (
    <div className="card p-3 sm:p-4">
      <p className="text-[11px] font-medium uppercase leading-tight tracking-wider text-slate-400">{label}</p>
      <p className={`num mt-1.5 break-words text-base font-semibold leading-tight sm:text-lg ${TONE[tone] || 'text-white'}`}>{value}</p>
      {hint && <p className="mt-0.5 truncate text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

const Cell = ({ k, v, bad, warn }) => (
  <div className="min-w-0"><dt className="truncate text-[10px] uppercase tracking-wider text-slate-500">{k}</dt>
    <dd className={`num truncate ${bad ? (warn ? 'text-amber-200' : 'font-semibold text-rose-300') : 'text-slate-200'}`}>{v}</dd></div>
);

/** Automatic alerts (differences, days without review, sales without settlement). */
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
