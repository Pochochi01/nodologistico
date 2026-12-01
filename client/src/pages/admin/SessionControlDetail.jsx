import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';
import { SALE_ESTADOS, SaleDetail } from '../pos/Sales';
import { ReceiptViewer } from '../pos/CashExpenses';
import { RESULTADOS, RESULTADO_LABEL, SessionBadge, debugControl } from './controlShared';
import { AuditTrail, Check, Mini } from './PosControlDetail';

const METODO = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', TRANSFERENCIA: 'Transferencia', OTRO: 'Otro' };
const CONCEPTO = { VENTA: 'ventas', COBRANZA: 'cobranzas', DEVOLUCION: 'devoluciones' };

/**
 * Control operativo → one CASH SESSION (the unit of control): its own sales, payments, expenses (with receipts),
 * expected vs declared collection and its independent review history. Nothing from other sessions is included.
 * Every administrator can register a review (POST /controls with cash_session_id).
 */
export default function SessionControlDetail() {
  // key = session id: moving from one cash session to another remounts the page, so no state (open review modal,
  // amounts typed, selected receipt…) can ever keep pointing to the previous session.
  const { id } = useParams();
  return <SessionControlView key={id} id={id} />;
}

function SessionControlView({ id }) {
  const { user } = useAuth();
  const { data, loading, error, reload } = useApi(`/controls/sessions/${id}`);
  const sales = useApi('/sales', { params: { session_id: id } });
  const [review, setReview] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [sale, setSale] = useState(null);
  const [trail, setTrail] = useState(null);
  useLiveEvents((ev) => { if (ev.entity === 'control' || ev.entity === 'sale') reload(); });

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox error={error} />;
  const s = data.sesion;
  debugControl('detalle de caja', { caja_seleccionada: Number(id), recibida: s.id, estado: s.estado, abierta: !s.cerrada_at });
  const cerrada = Boolean(s.cerrada_at);
  const bad = Math.abs(s.diferencia || 0) >= 0.01;

  return (
    <>
      <Link to="/app/control-operativo" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-400 hover:text-white"><Icon name="back" className="h-4 w-4" />Control operativo</Link>
      <PageHeader title={`${s.caja} #${s.id}`} subtitle={`${s.pos_codigo} · ${s.punto_venta} · ${fmtDateTime(s.abierta_at)} → ${cerrada ? fmtDateTime(s.cerrada_at) : 'abierta'}`}
        actions={(
          <>
            <Link to={`/app/control-operativo/${s.point_of_sale_id}`} className="btn-ghost">Ver punto de venta</Link>
            <button type="button" className="btn-primary" onClick={() => setReview(true)}><Icon name="check" />{cerrada ? 'Revisar caja' : 'Arqueo de caja abierta'}</button>
          </>
        )} />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <SessionBadge estado={s.estado} />
        {s.revisor && <span className="text-slate-400">Última revisión: {s.revisor} · {fmtDateTime(s.fecha_revision)}</span>}
        {s.rendida_por_periodo && !s.revisor && <span className="text-slate-400">Rendida por una revisión por período anterior</span>}
        {!cerrada && <span className="text-sky-200">Caja activa: podés hacer un arqueo parcial ahora; la revisión final se hace después del cierre.</span>}
        {cerrada && s.revision_parcial && <span className="text-amber-200">Tiene un arqueo parcial hecho con la caja abierta: falta la revisión final.</span>}
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <section className="card p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-400">Sesión</h2>
          <dl className="space-y-2 text-sm">
            <Row k="Apertura" v={`${fmtDateTime(s.abierta_at)} · ${s.abierta_por}`} />
            <Row k="Cierre" v={cerrada ? `${fmtDateTime(s.cerrada_at)} · ${s.cerrada_por || '—'}` : 'Abierta'} />
            <Row k="Monto inicial" v={fmtMoney(s.monto_inicial)} />
            <Row k="Efectivo esperado en caja" v={fmtMoney(s.efectivo_esperado)} />
            <Row k="Efectivo contado al cierre" v={s.efectivo_declarado === null ? '—' : fmtMoney(s.efectivo_declarado)} />
            <Row k="Revisiones de esta caja" v={fmtNum(s.revisiones)} />
          </dl>
        </section>
        <section className="card p-4 lg:col-span-2">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-400">Rendición de la caja</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Mini k="Ventas" v={fmtMoney(s.ventas_total)} hint={`${fmtNum(s.ventas_cantidad)} ventas · ${fmtNum(s.unidades)} u.`} />
            <Mini k="Cobrado" v={fmtMoney(s.cobrado_total)} hint={`efectivo ${fmtMoney(s.cobrado_efectivo)} · otros ${fmtMoney(s.cobrado_otros)}`} />
            <Mini k="Gastos" v={`− ${fmtMoney(s.gastos_total)}`} hint={`${fmtNum(s.gastos_cantidad)} gasto(s)`} />
            <Mini k="Recaudación esperada" v={fmtMoney(s.recaudacion_esperada)} hint="cobrado − gastos" />
            <Mini k="Recaudación declarada" v={s.recaudacion_declarada === null ? '—' : fmtMoney(s.recaudacion_declarada)} hint="efectivo contado − inicial + otros medios" />
            <Mini k="Diferencia" v={s.diferencia === null ? '—' : `${s.diferencia > 0 ? '+' : ''}${fmtMoney(s.diferencia)}`} hint={s.diferencia === null ? 'caja abierta' : bad ? (s.diferencia > 0 ? 'sobrante' : 'faltante') : 'sin diferencias'} bad={bad} />
          </div>
          {data.porMetodo.length > 0 && (
            <p className="mt-3 text-xs text-slate-500">Cobros: {data.porMetodo.map((p) => `${METODO[p.metodo]} ${CONCEPTO[p.concepto] || p.concepto} ${fmtMoney(p.monto)}`).join(' · ')}</p>
          )}
        </section>
      </div>

      <section className="mt-6">
        <h2 className="mb-2 text-base font-semibold text-white">Gastos de la caja <span className="text-sm font-normal text-slate-500">· {fmtMoney(s.gastos_total)}</span></h2>
        {!data.gastos.length ? <p className="text-sm text-slate-500">Sin gastos registrados en esta caja.</p> : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {data.gastos.map((g) => (
              <li key={g.id} className="card flex items-center gap-3 p-3">
                {g.comprobante_url ? (
                  <button type="button" onClick={() => setReceipt(g)} className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-white/5" aria-label={`Ver comprobante de ${g.concepto}`}>
                    <img src={g.comprobante_url.thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
                  </button>
                ) : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-white/[0.03] text-[10px] text-slate-600">sin comp.</span>}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-white">{g.concepto}</p>
                  <p className="truncate text-xs text-slate-500">{fmtDateTime(g.fecha)} · {g.usuario}{g.observaciones ? ` · ${g.observaciones}` : ''}</p>
                </div>
                <p className="num shrink-0 font-semibold text-rose-300">− {fmtMoney(g.monto)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-6">
        <h2 className="mb-2 text-base font-semibold text-white">Ventas de la caja</h2>
        {sales.loading && !sales.data ? <Loading /> : !sales.data?.length ? <p className="text-sm text-slate-500">Sin ventas en esta caja.</p> : (
          <div className="table-wrap">
            <table className="tbl min-w-[620px]">
              <thead><tr><th>Fecha</th><th>Número</th><th>Cliente</th><th>Vendedor</th><th className="text-right">Cant.</th><th className="text-right">Importe</th><th>Estado</th></tr></thead>
              <tbody>
                {sales.data.map((v) => (
                  <tr key={v.id} className="cursor-pointer" onClick={() => setSale(v.id)}>
                    <td className="whitespace-nowrap text-slate-400">{fmtDateTime(v.created_at)}</td><td className="num text-white">{v.numero}</td>
                    <td>{v.cliente}</td><td className="text-slate-400">{v.usuario}</td><td className="num text-right">{fmtNum(v.unidades)}</td>
                    <td className="num text-right">{fmtMoney(v.total)}</td><td><Badge tone={SALE_ESTADOS[v.estado][1]}>{SALE_ESTADOS[v.estado][0]}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-6">
        <h2 className="mb-2 text-base font-semibold text-white">Revisiones de esta caja</h2>
        {!data.historial.length ? <Empty icon="check" title="Sin revisiones">{cerrada ? 'Esta caja todavía no fue revisada.' : 'La caja está abierta: todavía no tiene arqueos.'}</Empty> : (
          <ol className="space-y-2">
            {data.historial.map((h) => (
              <li key={h.id} className="card p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-white"><span className="font-medium">{fmtDateTime(h.fecha_revision)}</span> · {h.administrador}
                    {h.parcial && <span className="ml-2 text-xs text-sky-300">arqueo parcial (caja abierta)</span>}</p>
                  <Badge tone={RESULTADO_LABEL[h.resultado].tone}>{RESULTADO_LABEL[h.resultado].label}</Badge>
                </div>
                <p className="mt-1 text-xs text-slate-400">Esperada {fmtMoney(h.recaudacion_esperada)} · informada {fmtMoney(h.recaudacion_informada)} · diferencia {fmtMoney(h.diferencia_monto)}{h.total_gastos > 0 ? ` · gastos ${fmtMoney(h.total_gastos)}` : ''}</p>
                <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                  <Check ok={h.coincide_venta_stock} label="Venta y stock" /><Check ok={h.coincide_venta_dinero} label="Venta y dinero" /><Check ok={h.coincide_sobrante} label="Stock sobrante" />
                  {h.diferencias_detectadas && <Badge tone="rose">Diferencias detectadas</Badge>}
                  {h.stock_fisico !== null && <Badge tone={h.diferencia_stock ? 'rose' : 'emerald'}>Stock {h.diferencia_stock > 0 ? '+' : ''}{fmtNum(h.diferencia_stock)} u. ({h.items.length} contados)</Badge>}
                </div>
                {h.observaciones && <p className="mt-2 whitespace-pre-wrap rounded-xl bg-white/[0.03] px-3 py-2 text-sm text-slate-200">{h.observaciones}</p>}
                <button type="button" className="mt-2 text-xs text-slate-500 hover:text-slate-300" onClick={() => setTrail(h)}>Ver registro de auditoría</button>
              </li>
            ))}
          </ol>
        )}
      </section>

      {review && <SessionReview data={data} user={user} onClose={() => setReview(false)} onSaved={() => { setReview(false); reload(); }} />}
      {receipt && <ReceiptViewer expense={receipt} onClose={() => setReceipt(null)} />}
      {sale && <SaleDetail id={sale} onClose={() => setSale(null)} onChanged={() => { sales.reload(); reload(); }} />}
      {trail && <AuditTrail control={trail} onClose={() => setTrail(null)} />}
    </>
  );
}

const Row = ({ k, v }) => (
  <div className="flex items-start justify-between gap-3"><dt className="shrink-0 text-slate-400">{k}</dt><dd className="min-w-0 text-right text-slate-100">{v}</dd></div>
);

/** Review of THIS cash session. Server-side snapshot; date, time and administrator are stamped by the server. */
function SessionReview({ data, user, onClose, onSaved }) {
  const s = data.sesion;
  const abierta = !s.cerrada_at;
  const [checks, setChecks] = useState({ coincide_venta_stock: false, coincide_venta_dinero: false, coincide_sobrante: false, diferencias_detectadas: false });
  const [resultado, setResultado] = useState('');
  const [obs, setObs] = useState('');
  // Open session: no closing yet → the counted collection is typed by the reviewer (empty on purpose)
  const [informada, setInformada] = useState(abierta ? '' : String(s.recaudacion_declarada ?? ''));
  const [conteo, setConteo] = useState({});
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const products = useMemo(() => smartFilter(data.stock, q, (p) => [p.nombre_producto, p.sku]), [data.stock, q]);
  const counted = data.stock.filter((p) => conteo[p.product_id] !== undefined && conteo[p.product_id] !== '');
  const difStock = counted.reduce((a, p) => a + (Number(conteo[p.product_id]) - p.stock_actual), 0);
  const difMonto = Math.round((Number(informada || 0) - s.recaudacion_esperada) * 100) / 100;
  const detected = checks.diferencias_detectadas || difStock !== 0 || Math.abs(difMonto) >= 0.01;
  const needsObs = ['OBSERVADO', 'RECHAZADO'].includes(resultado) || (resultado === 'APROBADO' && detected);

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    // The review ALWAYS uses the session of this screen (s.id from the server), and sends the state it displayed so the
    // server rejects it if the session was closed meanwhile (never saved over figures nobody saw).
    const payload = { cash_session_id: s.id, caja_abierta: abierta };
    debugControl('revisión: enviando', { caja_seleccionada: s.id, caja_abierta: abierta, resultado });
    try {
      const res = await api.post('/controls', {
        ...payload, resultado, observaciones: obs, ...checks,
        recaudacion_informada: informada === '' ? undefined : Number(informada),
        conteo: counted.map((p) => ({ product_id: p.product_id, stock_fisico: Number(conteo[p.product_id]) })),
      });
      debugControl('revisión: respuesta', res.data);
      toast(`Caja #${s.id}: ${abierta ? 'arqueo parcial' : RESULTADO_LABEL[resultado].label}`);
      onSaved();
    } catch (e2) { debugControl('revisión: error', { status: e2.status, message: e2.message }); setErr(e2); } finally { setBusy(false); }
  };

  const footer = (
    <div className="space-y-2">
      <ErrorBox error={err} />
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-slate-400">{detected ? <span className="text-rose-300">Con diferencias{needsObs ? ' · requiere observaciones' : ''}</span> : 'Sin diferencias calculadas'}</p>
        <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
        <button type="submit" form="session-review" className="btn-primary" disabled={busy || !resultado || (needsObs && !obs.trim()) || (abierta && informada === '')}>{busy ? <Spinner /> : 'Registrar revisión'}</button>
      </div>
    </div>
  );

  return (
    <Modal open onClose={onClose} title={abierta ? `Arqueo de caja #${s.id}` : `Revisar caja #${s.id}`} subtitle={`${s.pos_codigo} · ${s.caja} · ${fmtDateTime(s.abierta_at)} → ${abierta ? 'abierta' : fmtDateTime(s.cerrada_at)}`} wide full footer={footer}>
      <form id="session-review" onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Fecha de revisión"><input className="input" value={new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })} disabled /></Field>
          <Field label="Administrador"><input className="input" value={user.nombre} disabled /></Field>
        </div>
        <p className="-mt-2 text-xs text-slate-500">Se revisa solo esta caja: sus ventas, cobros y gastos. La fecha, la hora y el administrador los registra el servidor.</p>
        {abierta && <p className="rounded-xl bg-sky-400/10 px-3 py-2 text-sm text-sky-100">La caja está abierta: esto es un <b>arqueo parcial</b> con las cifras de este momento. Queda en el historial, pero la caja vuelve a quedar pendiente al cerrarse y necesita su revisión final.</p>}

        <section className="grid gap-2 sm:grid-cols-4">
          <Mini k="Ventas" v={fmtMoney(s.ventas_total)} hint={`${fmtNum(s.ventas_cantidad)} ventas`} />
          <Mini k="Gastos" v={`− ${fmtMoney(s.gastos_total)}`} />
          <Mini k="Recaudación esperada" v={fmtMoney(s.recaudacion_esperada)} hint="cobrado − gastos" />
          <Field label={abierta ? 'Recaudación contada (arqueo)' : 'Recaudación rendida'}>
            <input className="input num" type="number" step="0.01" inputMode="decimal" required={abierta} value={informada} onChange={(e) => setInformada(e.target.value)} placeholder={abierta ? 'Obligatorio' : ''} />
            <span className={`mt-1 block text-xs ${Math.abs(difMonto) >= 0.01 ? 'text-rose-300' : 'text-slate-500'}`}>Diferencia {difMonto > 0 ? '+' : ''}{fmtMoney(difMonto)}</span>
          </Field>
        </section>

        <fieldset>
          <legend className="label">Resultado del control</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {[['coincide_venta_stock', 'Coincide venta y stock'], ['coincide_venta_dinero', 'Coincide venta y dinero rendido'], ['coincide_sobrante', 'Coincide stock sobrante'], ['diferencias_detectadas', 'Diferencias detectadas']].map(([k, l]) => (
              <label key={k} className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl px-3 text-sm ${checks[k] ? (k === 'diferencias_detectadas' ? 'bg-rose-500/10 text-rose-200' : 'bg-brand-400/10 text-brand-200') : 'bg-white/[0.03] text-slate-300'}`}>
                <input type="checkbox" className="h-4 w-4 accent-teal-400" checked={checks[k]} onChange={(e) => setChecks({ ...checks, [k]: e.target.checked })} />{l}
              </label>
            ))}
          </div>
        </fieldset>

        <details className="rounded-2xl border border-white/[0.07] p-3" open={counted.length > 0}>
          <summary className="cursor-pointer text-sm font-medium text-white">Conteo físico (opcional){counted.length > 0 && <span className="ml-2 text-xs text-slate-400">{counted.length} contados · diferencia {difStock > 0 ? '+' : ''}{difStock} u.</span>}</summary>
          <p className="mt-1 text-xs text-slate-500">Se compara contra el stock actual del sistema. Dejá vacío lo que no contaste.</p>
          <input className="input mt-2" placeholder="Buscar producto" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto a contar" />
          <ul className="scroll-area mt-2 max-h-72 divide-y divide-white/[0.05]">
            {products.map((p) => {
              const v = conteo[p.product_id];
              const d = v === undefined || v === '' ? null : Number(v) - p.stock_actual;
              return (
                <li key={p.product_id} className="flex items-center gap-2 py-1.5">
                  <div className="min-w-0 flex-1"><p className="truncate text-sm text-white">{p.nombre_producto}</p><p className="num text-xs text-slate-500">{p.sku} · sistema {fmtNum(p.stock_actual)}</p></div>
                  {d !== null && <span className={`num w-12 shrink-0 text-right text-xs ${d ? 'text-rose-300' : 'text-emerald-300'}`}>{d > 0 ? '+' : ''}{d}</span>}
                  <input className="input num h-10 w-20 shrink-0 text-right" type="number" min="0" inputMode="numeric" placeholder="—" value={v ?? ''}
                    onChange={(e) => setConteo({ ...conteo, [p.product_id]: e.target.value })} aria-label={`Stock físico ${p.nombre_producto}`} />
                </li>
              );
            })}
          </ul>
        </details>

        <fieldset>
          <legend className="label">Resolución</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup">
            {RESULTADOS.map((o) => (
              <button key={o.key} type="button" role="radio" aria-checked={resultado === o.key} onClick={() => setResultado(o.key)}
                className={`min-h-[44px] rounded-xl px-3 text-sm font-medium transition-colors ${resultado === o.key ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{o.label}</button>
            ))}
          </div>
        </fieldset>

        <Field label={`Observaciones${needsObs ? ' (obligatorias)' : ''}`}>
          <textarea className="input min-h-[96px]" maxLength={2000} required={needsObs} value={obs} onChange={(e) => setObs(e.target.value)}
            placeholder={needsObs ? 'Detallá las diferencias y cómo se resuelven' : 'Comentarios de la revisión'} />
        </Field>
      </form>
    </Modal>
  );
}
