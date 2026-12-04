import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Tabs } from '../../components/ui';
import { MOV_TIPOS, fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';
import { SALE_ESTADOS, SaleDetail } from '../pos/Sales';
import {
  ALERT_TONE, Light, RENDICION, RESULTADO_LABEL, ReportsButton, RevisionBadge, SessionBadge, defaultPeriod, exportCsv, useControlBase,
} from './controlShared';

/**
 * Control operativo → detalle de un punto de venta: datos generales, resumen operativo, alertas y solapas
 * Ventas (/sales), Movimientos (/stock-movements), Auditoría (cierres de caja + historial de revisiones).
 * Reviews are registered per CASH SESSION (SessionControlDetail); here: PV-level analysis and its review history.
 */
export default function PosControlDetail() {
  const { id } = useParams();
  const base = useControlBase();
  const [sp, setSp] = useSearchParams();
  const def = defaultPeriod();
  const period = { desde: sp.get('desde') || def.desde, hasta: sp.get('hasta') || def.hasta };
  const { data, loading, error, reload } = useApi(`/controls/points-of-sale/${id}`, { params: period });
  const [tab, setTab] = useState('ventas');
  useLiveEvents((ev) => { if (['sale', 'control', 'transfer'].includes(ev.entity) && (!ev.point_of_sale_id || ev.point_of_sale_id === Number(id))) reload(); });
  const setP = (k) => (e) => { const next = new URLSearchParams(sp); next.set(k, e.target.value); setSp(next, { replace: true }); };

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox error={error} />;
  const r = data.resumen;
  const last = data.historial[0];

  return (
    <>
      <Link to={`${base}?desde=${period.desde}&hasta=${period.hasta}`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white">
        <Icon name="back" className="h-4 w-4" />Control operativo
      </Link>
      <PageHeader title={`${r.codigo} · ${r.nombre}`} subtitle={r.responsables ? `Responsable: ${r.responsables}` : 'Sin responsable asignado'}
        actions={(
          <>
            <ReportsButton params={{ ...period, point_of_sale_id: id }} />
          </>
        )} />

      <div className="card mb-4 grid grid-cols-2 gap-3 p-3 sm:max-w-md sm:p-4">
        <Field label="Desde"><input className="input" type="date" value={period.desde} max={period.hasta} onChange={setP('desde')} /></Field>
        <Field label="Hasta"><input className="input" type="date" value={period.hasta} min={period.desde} onChange={setP('hasta')} /></Field>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        {/* Datos generales */}
        <section className="card p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-400">Datos generales</h2>
          <dl className="space-y-2 text-sm">
            <Row k="Punto de venta" v={`${r.codigo} · ${r.nombre}${r.activo ? '' : ' (inactivo)'}`} />
            <Row k="Responsable" v={r.responsables || '—'} />
            <Row k="Fecha de apertura" v={fmtDate(r.fecha_apertura)} />
            <Row k="Estado actual" v={<span className="flex items-center justify-end gap-2"><Light value={r.semaforo} /><RevisionBadge estado={r.estado_revision} /></span>} />
            <Row k="Rendición" v={<Badge tone={RENDICION[r.estado_rendicion].tone}>{RENDICION[r.estado_rendicion].label}</Badge>} />
            <Row k="Última revisión" v={last ? `${fmtDateTime(last.fecha_revision)} · ${last.administrador}` : 'Nunca'} />
            <Row k="Rendido hasta" v={r.ultimo_aprobado ? fmtDate(r.ultimo_aprobado) : 'Sin rendiciones aprobadas'} />
          </dl>
        </section>

        {/* Resumen operativo */}
        <section className="card p-4 lg:col-span-2">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-400">Resumen operativo · {fmtDate(period.desde)} a {fmtDate(period.hasta)}</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Mini k="Ventas" v={fmtNum(r.ventas)} />
            <Mini k="Importe vendido" v={fmtMoney(r.importe)} />
            <Mini k="Productos vendidos" v={fmtNum(r.unidades)} />
            <Mini k="Pedidos al depósito" v={fmtNum(r.pedidos)} />
            <Mini k="Ingresos de mercadería" v={fmtNum(r.entradas)} hint={`${fmtNum(r.stock_asignado)} del depósito`} />
            <Mini k="Stock inicial" v={fmtNum(r.stock_inicial)} hint={r.stock_inicial < 0 ? 'inconsistente: stock cargado sin movimiento' : undefined} bad={r.stock_inicial < 0} />
            <Mini k="Stock actual" v={fmtNum(r.stock_actual)} />
            <Mini k="Diferencias" v={`${r.diferencia_stock > 0 ? '+' : ''}${fmtNum(r.diferencia_stock)} u.`} hint={`caja ${fmtMoney(r.diferencia_monto)}`}
              bad={r.diferencia_stock !== 0 || Math.abs(r.diferencia_monto) >= 0.01} />
          </div>
          {r.alertas.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {r.alertas.map((a) => <li key={a.tipo} className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm ${ALERT_TONE[a.severidad]}`}><Icon name="alert" className="h-4 w-4 shrink-0" />{a.mensaje}</li>)}
            </ul>
          )}
        </section>
      </div>

      <div className="mt-6">
        <Tabs value={tab} onChange={setTab} tabs={[
          { key: 'ventas', label: 'Ventas', count: r.ventas },
          { key: 'movimientos', label: 'Movimientos de stock' },
          { key: 'auditoria', label: 'Auditoría', count: data.historial.length },
        ]} />
        {tab === 'ventas' && <SalesTab posId={id} period={period} vendedores={data.vendedores} />}
        {tab === 'movimientos' && <MovementsTab posId={id} period={period} />}
        {tab === 'auditoria' && <AuditTab data={data} />}
      </div>

    </>
  );
}

const Row = ({ k, v }) => (
  <div className="flex items-start justify-between gap-3"><dt className="shrink-0 text-slate-400">{k}</dt><dd className="min-w-0 text-right text-slate-100">{v}</dd></div>
);
export const Mini = ({ k, v, hint, bad }) => (
  <div className={`rounded-xl px-3 py-2.5 ${bad ? 'bg-rose-500/10' : 'bg-white/[0.03]'}`}>
    <p className="truncate text-[11px] uppercase tracking-wider text-slate-500">{k}</p>
    <p className={`num truncate text-base font-semibold ${bad ? 'text-rose-300' : 'text-white'}`}>{v}</p>
    {hint && <p className="truncate text-xs text-slate-500">{hint}</p>}
  </div>
);

// ------------------------------------------------------------------ Ventas
function SalesTab({ posId, period, vendedores }) {
  const search = useSmartSearch();
  const [f, setF] = useState({ estado: '', user_id: '' });
  const params = Object.fromEntries(Object.entries({ point_of_sale_id: posId, ...period, ...f, q: search.query }).filter(([, v]) => v));
  const { data, loading, error, reload } = useApi('/sales', { params });
  const [open, setOpen] = useState(null);
  const total = (data || []).filter((s) => s.estado !== 'ANULADA').reduce((a, s) => ({ n: a.n + 1, u: a.u + Number(s.unidades), t: a.t + Number(s.total) }), { n: 0, u: 0, t: 0 });
  const doExport = () => exportCsv(`ventas_${posId}_${period.desde}_${period.hasta}`, [
    { key: 'created_at', label: 'Fecha' }, { key: 'numero', label: 'Número' }, { key: 'cliente', label: 'Cliente' }, { key: 'usuario', label: 'Vendedor' },
    { key: 'productos', label: 'Productos' }, { key: 'unidades', label: 'Cantidad' }, { key: 'total', label: 'Importe' },
    { label: 'Estado', value: (s) => SALE_ESTADOS[s.estado][0] },
  ], data || []);

  return (
    <>
      <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_180px_200px_auto]">
        <input className="input" placeholder="Buscar por número, cliente o DNI" value={search.text} onChange={search.onChange} aria-label="Buscar ventas" />
        <select className="input" value={f.estado} onChange={(e) => setF({ ...f, estado: e.target.value })} aria-label="Estado">
          <option value="">Todos los estados</option>
          {Object.entries(SALE_ESTADOS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select className="input" value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })} aria-label="Vendedor">
          <option value="">Todos los vendedores</option>
          {vendedores.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
        </select>
        <button type="button" className="btn-ghost" disabled={!data?.length} onClick={doExport}><Icon name="inbox" />Exportar</button>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !data?.length ? <Empty icon="tag" title="Sin ventas para el filtro" /> : (
        <>
          <p className="mb-2 text-xs text-slate-400">{fmtNum(total.n)} ventas · {fmtNum(total.u)} unidades · <span className="num text-slate-200">{fmtMoney(total.t)}</span>
            {data.length >= 300 && ' · se muestran las 300 más recientes: acotá el período'}</p>
          <ul className="space-y-2 md:hidden">
            {data.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => setOpen(s.id)} className="card w-full p-3 text-left">
                  <div className="flex justify-between gap-2"><span className="num font-medium text-white">{s.numero}</span><span className="num font-semibold text-white">{fmtMoney(s.total)}</span></div>
                  <div className="mt-0.5 flex justify-between gap-2 text-xs text-slate-400"><span className="truncate">{s.cliente} · {s.usuario}</span><span className="shrink-0">{fmtDateTime(s.created_at)}</span></div>
                  <div className="mt-1 flex items-center justify-between text-xs text-slate-500"><span>{fmtNum(s.productos)} prod. · {fmtNum(s.unidades)} u.</span><Badge tone={SALE_ESTADOS[s.estado][1]}>{SALE_ESTADOS[s.estado][0]}</Badge></div>
                </button>
              </li>
            ))}
          </ul>
          <div className="table-wrap hidden md:block">
            <table className="tbl">
              <thead><tr><th>Fecha</th><th>Número</th><th>Cliente</th><th>Vendedor</th><th className="text-right">Productos</th><th className="text-right">Cantidad</th><th className="text-right">Importe</th><th>Estado</th></tr></thead>
              <tbody>
                {data.map((s) => (
                  <tr key={s.id} className="cursor-pointer" onClick={() => setOpen(s.id)}>
                    <td className="whitespace-nowrap text-slate-400">{fmtDateTime(s.created_at)}</td>
                    <td className="num font-medium text-white">{s.numero}</td>
                    <td>{s.cliente}</td>
                    <td className="text-slate-400">{s.usuario}</td>
                    <td className="num text-right">{fmtNum(s.productos)}</td>
                    <td className="num text-right">{fmtNum(s.unidades)}</td>
                    <td className="num text-right">{fmtMoney(s.total)}</td>
                    <td><Badge tone={SALE_ESTADOS[s.estado][1]}>{SALE_ESTADOS[s.estado][0]}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {open && <SaleDetail id={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

// ------------------------------------------------------------------ Movimientos
function MovementsTab({ posId, period }) {
  const [tipo, setTipo] = useState('');
  const [q, setQ] = useState('');
  const { data, loading, error } = useApi('/stock-movements', { params: { point_of_sale_id: posId, ...period, limit: 1000, ...(tipo ? { tipo } : {}) } });
  const rows = useMemo(() => smartFilter(data || [], q, (m) => [m.nombre_producto, m.sku, m.usuario, m.observacion, m.transferencia]), [data, q]);
  const motivo = (m) => m.observacion || (m.transferencia ? `Transferencia ${m.transferencia}` : '—');
  const doExport = () => exportCsv(`movimientos_${posId}_${period.desde}_${period.hasta}`, [
    { key: 'created_at', label: 'Fecha' }, { label: 'Tipo', value: (m) => MOV_TIPOS[m.tipo]?.label || m.tipo }, { key: 'sku', label: 'Código' },
    { key: 'nombre_producto', label: 'Producto' }, { key: 'cantidad', label: 'Cantidad' }, { label: 'Motivo', value: motivo }, { key: 'usuario', label: 'Usuario' },
  ], rows);
  return (
    <>
      <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_200px_auto]">
        <input className="input" placeholder="Buscar producto, usuario o motivo" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar movimientos" />
        <select className="input" value={tipo} onChange={(e) => setTipo(e.target.value)} aria-label="Tipo">
          <option value="">Todos los tipos</option>
          {['INGRESO', 'EGRESO', 'TRANSFERENCIA', 'AJUSTE'].map((t) => <option key={t} value={t}>{MOV_TIPOS[t].label}</option>)}
        </select>
        <button type="button" className="btn-ghost" disabled={!rows.length} onClick={doExport}><Icon name="inbox" />Exportar</button>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !rows.length ? <Empty icon="arrow" title="Sin movimientos en el período" /> : (
        <>
          <ul className="space-y-1.5 md:hidden">
            {rows.map((m) => (
              <li key={m.id} className="card flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{m.nombre_producto}</p>
                  <p className="truncate text-xs text-slate-500">{fmtDateTime(m.created_at)} · {m.usuario || '—'} · {motivo(m)}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className={`num font-semibold ${m.cantidad > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{m.cantidad > 0 ? '+' : ''}{fmtNum(m.cantidad)}</p>
                  <Badge tone={MOV_TIPOS[m.tipo]?.tone}>{MOV_TIPOS[m.tipo]?.label || m.tipo}</Badge>
                </div>
              </li>
            ))}
          </ul>
          <div className="table-wrap hidden md:block">
            <table className="tbl">
              <thead><tr><th>Fecha</th><th>Tipo</th><th>Producto</th><th className="text-right">Cantidad</th><th>Motivo</th><th>Usuario</th></tr></thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id}>
                    <td className="whitespace-nowrap text-slate-400">{fmtDateTime(m.created_at)}</td>
                    <td><Badge tone={MOV_TIPOS[m.tipo]?.tone}>{MOV_TIPOS[m.tipo]?.label || m.tipo}</Badge></td>
                    <td><span className="text-white">{m.nombre_producto}</span> <span className="num text-xs text-slate-500">{m.sku}</span></td>
                    <td className={`num text-right font-semibold ${m.cantidad > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{m.cantidad > 0 ? '+' : ''}{fmtNum(m.cantidad)}</td>
                    <td className="max-w-[260px] truncate text-slate-400">{motivo(m)}</td>
                    <td className="text-slate-400">{m.usuario || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data?.length >= 1000 && <p className="mt-2 text-xs text-slate-500">Se muestran los 1000 movimientos más recientes: acotá el período.</p>}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Auditoría
function AuditTab({ data }) {
  const base = useControlBase();
  const r = data.resumen;
  const lastCount = data.historial.find((h) => h.stock_fisico !== null);
  const [trail, setTrail] = useState(null);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Mini k="Stock teórico" v={fmtNum(r.stock_teorico)} hint="al cierre del período" />
        <Mini k="Stock físico informado" v={lastCount ? fmtNum(lastCount.stock_fisico) : '—'} hint={lastCount ? `conteo ${fmtDate(lastCount.fecha_revision)} · teórico ${fmtNum(lastCount.stock_teorico)}` : 'Sin conteos'} />
        <Mini k="Diferencia de stock" v={`${r.diferencia_stock > 0 ? '+' : ''}${fmtNum(r.diferencia_stock)} u.`} bad={r.diferencia_stock !== 0} />
        <Mini k="Ventas registradas" v={fmtMoney(r.importe)} hint={`${fmtNum(r.ventas)} ventas`} />
        <Mini k="Recaudación informada" v={fmtMoney(r.recaudacion_informada)} hint={`esperada ${fmtMoney(r.recaudacion_esperada)}`} />
        <Mini k="Diferencia monetaria" v={fmtMoney(r.diferencia_monto)} hint={`${fmtNum(r.cierres_con_diferencia)} de ${fmtNum(r.cierres)} cierres`} bad={Math.abs(r.diferencia_monto) >= 0.01} />
      </div>

      <section>
        <h3 className="mb-2 text-sm font-semibold text-white">Cajas cerradas del período <span className="font-normal text-slate-500">· cada una se revisa por separado</span></h3>
        {!data.cierres.length ? <p className="text-sm text-slate-500">Sin cierres de caja en el período.</p> : (
          <div className="table-wrap">
            <table className="tbl min-w-[760px]">
              <thead><tr><th>Cierre</th><th>Caja</th><th>Cerró</th><th className="text-right">Gastos</th><th className="text-right">Esperada</th><th className="text-right">Declarada</th><th className="text-right">Diferencia</th><th>Estado</th></tr></thead>
              <tbody>
                {data.cierres.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap text-slate-400">{fmtDateTime(c.cerrada_at)}</td>
                    <td><Link to={`${base}/caja/${c.id}`} className="text-white hover:text-brand-300">{c.caja} <span className="num text-slate-500">#{c.id}</span></Link></td>
                    <td className="text-slate-400">{c.cerrada_por || '—'}</td>
                    <td className="num text-right text-slate-300">{fmtMoney(c.gastos)}</td>
                    <td className="num text-right">{fmtMoney(c.recaudacion_esperada)}</td><td className="num text-right">{fmtMoney(c.recaudacion_declarada)}</td>
                    <td className={`num text-right ${Math.abs(c.diferencia) >= 0.01 ? 'font-semibold text-rose-300' : 'text-slate-500'}`}>{fmtMoney(c.diferencia)}</td>
                    <td><SessionBadge estado={c.estado} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold text-white">Historial de controles</h3>
        {!data.historial.length ? <Empty icon="check" title="Sin revisiones">Todavía no se registraron controles para este punto de venta.</Empty> : (
          <ol className="relative space-y-3 border-l border-white/10 pl-4">
            {data.historial.map((h) => (
              <li key={h.id} className="relative">
                <span className={`absolute -left-[21px] top-3 h-2.5 w-2.5 rounded-full ${{ APROBADO: 'bg-emerald-400', OBSERVADO: 'bg-amber-400', RECHAZADO: 'bg-rose-500', PENDIENTE_REVISION: 'bg-sky-400' }[h.resultado]}`} />
                <div className="card p-3 sm:p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-white"><span className="font-medium">{fmtDateTime(h.fecha_revision)}</span> · {h.administrador}
                      {h.cash_session_id
                        ? <Link to={`${base}/caja/${h.cash_session_id}`} className="ml-2 text-xs text-brand-400">{h.caja} #{h.cash_session_id}</Link>
                        : <span className="ml-2 text-xs text-slate-500">revisión por período (anterior)</span>}</p>
                    <Badge tone={RESULTADO_LABEL[h.resultado].tone}>{RESULTADO_LABEL[h.resultado].label}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{h.cash_session_id ? `Caja ${fmtDateTime(h.caja_abierta_at)} → ${fmtDateTime(h.caja_cerrada_at)}` : `Período ${fmtDate(h.periodo_desde)} a ${fmtDate(h.periodo_hasta)}`} · {fmtNum(h.ventas_cantidad)} ventas · {fmtMoney(h.ventas_total)}{h.total_gastos > 0 ? ` · gastos ${fmtMoney(h.total_gastos)}` : ''}
                    {' · '}recaudación {fmtMoney(h.recaudacion_informada)} / esperada {fmtMoney(h.recaudacion_esperada)}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                    <Check ok={h.coincide_venta_stock} label="Venta y stock" />
                    <Check ok={h.coincide_venta_dinero} label="Venta y dinero" />
                    <Check ok={h.coincide_sobrante} label="Stock sobrante" />
                    {h.diferencias_detectadas && <Badge tone="rose">Diferencias detectadas</Badge>}
                    {Math.abs(h.diferencia_monto) >= 0.01 && <Badge tone="rose">Dinero {h.diferencia_monto > 0 ? '+' : ''}{fmtMoney(h.diferencia_monto)}</Badge>}
                    {h.stock_fisico !== null && <Badge tone={h.diferencia_stock ? 'rose' : 'emerald'}>Stock {h.diferencia_stock > 0 ? '+' : ''}{fmtNum(h.diferencia_stock)} u. ({h.items.length} contados)</Badge>}
                  </div>
                  {h.observaciones && <p className="mt-2 whitespace-pre-wrap rounded-xl bg-white/[0.03] px-3 py-2 text-sm text-slate-200">{h.observaciones}</p>}
                  {h.items.some((i) => i.diferencia !== 0) && (
                    <details className="mt-2 text-xs text-slate-400">
                      <summary className="cursor-pointer text-brand-400">Productos con diferencia</summary>
                      <ul className="mt-1 space-y-0.5">{h.items.filter((i) => i.diferencia !== 0).map((i) => (
                        <li key={i.product_id} className="flex justify-between gap-2"><span className="truncate">{i.nombre_producto} <span className="num">{i.sku}</span></span>
                          <span className="num shrink-0">{fmtNum(i.stock_teorico)} → {fmtNum(i.stock_fisico)} (<span className={i.diferencia < 0 ? 'text-rose-300' : 'text-emerald-300'}>{i.diferencia > 0 ? '+' : ''}{i.diferencia}</span>)</span></li>
                      ))}</ul>
                    </details>
                  )}
                  <button type="button" className="mt-2 text-xs text-slate-500 hover:text-slate-300" onClick={() => setTrail(h)}>Ver registro de auditoría</button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
      {trail && <AuditTrail control={trail} onClose={() => setTrail(null)} />}
    </div>
  );
}
export const Check = ({ ok, label }) => <Badge tone={ok ? 'emerald' : 'slate'}>{ok ? '✓' : '✗'} {label}</Badge>;

export function AuditTrail({ control, onClose }) {
  const { data, loading, error } = useApi(`/controls/${control.id}/audit`);
  return (
    <Modal open onClose={onClose} title="Registro de auditoría" subtitle={`Revisión #${control.id} · inmutable`}>
      <ErrorBox error={error} />
      {loading ? <Loading /> : (
        <ul className="space-y-2 text-sm">
          {data?.map((a) => (
            <li key={a.id} className="rounded-xl bg-white/[0.03] px-3 py-2">
              <p className="text-white">{a.accion} · {a.usuario || '—'} <span className="text-xs text-slate-500">{fmtDateTime(a.created_at)} · IP {a.ip || '—'}</span></p>
              <p className="text-xs text-slate-400">{REVISION_TEXT(a.estado_anterior)} → {REVISION_TEXT(a.estado_nuevo)}</p>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
const REVISION_TEXT = (k) => (k === 'SIN_CONTROL' ? 'Sin control' : RESULTADO_LABEL[k]?.label || k || '—');
