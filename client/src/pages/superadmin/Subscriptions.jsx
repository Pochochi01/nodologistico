import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Stat, Tabs, useToast } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';

/**
 * ADMINISTRACIÓN DE SUSCRIPCIONES (platform owner, SUPER_ADMIN only — the API enforces it too):
 * indicators, list of every complex with filters/search/pagination, detail with administrative actions, manual
 * payments, payment links, and the Mercado Pago configuration (OAuth) + the contact shown to blocked customers.
 */
export const SUB_ESTADO = {
  ACTIVA: { tone: 'emerald', label: 'Al día' },
  PENDIENTE_PAGO: { tone: 'amber', label: 'Pendiente de pago' },
  VENCIDA: { tone: 'rose', label: 'Vencida' },
  SUSPENDIDA: { tone: 'violet', label: 'Suspendida' },
  CANCELADA: { tone: 'slate', label: 'Cancelada' },
};
const PAGO_ESTADO = {
  APROBADO: 'emerald', PENDIENTE: 'amber', RECHAZADO: 'rose', CANCELADO: 'slate', DEVUELTO: 'violet', CONTRACARGO: 'rose', EN_MEDIACION: 'amber',
};
const FILTROS = [['todos', 'Todos'], ['activos', 'Activos'], ['inactivos', 'Inactivos'], ['al_dia', 'Al día'], ['pendientes', 'Pendientes'], ['vencidos', 'Vencidos'], ['suspendidos', 'Suspendidos'], ['sin_suscripcion', 'Sin suscripción']];
const money = (v, cur = 'ARS') => (cur === 'ARS' ? fmtMoney(v) : `${cur} ${fmtNum(v)}`);
const SubBadge = ({ estado }) => (estado ? <Badge tone={SUB_ESTADO[estado].tone}>{SUB_ESTADO[estado].label}</Badge> : <Badge>Sin suscripción</Badge>);
const ComplexBadge = ({ activo }) => <Badge tone={activo ? 'emerald' : 'rose'}>{activo ? 'Activo' : 'Inactivo'}</Badge>;

export default function Subscriptions() {
  const [sp, setSp] = useSearchParams();
  const [filtro, setFiltro] = useState('todos');
  const [page, setPage] = useState(1);
  const search = useSmartSearch({ delay: 250 });
  const list = useApi('/admin/subscriptions', { params: { filtro, q: search.query || undefined, page } });
  const [open, setOpen] = useState(null); // { id } detail · { create: complex } new subscription
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const mpMsg = sp.get('mp');
  useEffect(() => { setPage(1); }, [filtro, search.query]);
  const k = list.data?.kpis;

  const runCheck = async () => {
    setBusy(true);
    try { const { data } = await api.post('/admin/subscriptions/run-check'); toast(data.skipped ? 'El control ya se está ejecutando' : `Control ejecutado: ${data.revisadas} revisadas, ${data.cambios} cambios`); list.reload(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Administración de suscripciones" subtitle="Suscripción mensual de cada complejo: vencimientos, pagos, bloqueo y reactivación automáticos."
        actions={<button type="button" className="btn-ghost min-h-[44px]" onClick={runCheck} disabled={busy}>{busy ? <Spinner /> : <><Icon name="refresh" />Ejecutar control ahora</>}</button>} />
      {mpMsg && (
        <div className={`mb-4 flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${mpMsg === 'ok' ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200' : 'border-rose-400/30 bg-rose-400/10 text-rose-200'}`} role="status">
          <span>{mpMsg === 'ok' ? 'Cuenta de Mercado Pago vinculada correctamente.' : `No se pudo vincular Mercado Pago: ${sp.get('detalle') || 'error desconocido'}`}</span>
          <button type="button" className="shrink-0" onClick={() => setSp({}, { replace: true })} aria-label="Cerrar aviso"><Icon name="x" className="h-4 w-4" /></button>
        </div>
      )}
      <ErrorBox error={list.error} />
      {k && (
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
          <Stat label="Complejos" value={fmtNum(k.total)} hint={`${fmtNum(k.activos)} activos · ${fmtNum(k.inactivos)} inactivos`} />
          <Stat label="Al día" value={fmtNum(k.al_dia)} accent="text-emerald-300" />
          <Stat label="Pendientes" value={fmtNum(k.pendientes)} accent="text-amber-300" hint="Dentro del plazo" />
          <Stat label="Vencidas" value={fmtNum(k.vencidas)} accent={k.vencidas ? 'text-rose-300' : 'text-white'} hint={`${fmtNum(k.suspendidas)} suspendidas`} />
          <Stat label="Próximos vencimientos" value={fmtNum(k.proximos_vencimientos)} hint="En 10 días" />
          <Stat label="Pendiente de cobro" value={fmtMoney(k.pendiente_cobro)} accent="text-amber-300" />
          <Stat label="Cobrado este mes" value={fmtMoney(k.cobrado_mes)} accent="text-emerald-300" />
          <Stat label="Sin suscripción" value={fmtNum(k.sin_suscripcion)} hint="Acceso sin control de pago" />
        </div>
      )}
      {list.data?.proximos?.length > 0 && (
        <div className="card mb-6 p-4">
          <h2 className="mb-2 text-sm font-semibold text-white">Próximos vencimientos</h2>
          <ul className="divide-y divide-white/[0.06] text-sm">
            {list.data.proximos.map((p) => (
              <li key={`${p.nombre}-${p.periodo}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 text-slate-200">{p.nombre} <span className="text-slate-500">· {p.periodo}</span></span>
                <span className="num text-slate-300">{fmtDate(p.vencimiento)} · {money(p.saldo, p.moneda)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Tabs value={filtro} onChange={setFiltro} tabs={FILTROS.map(([key, label]) => ({ key, label }))} />
      <label className="relative mb-3 block">
        <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input className="input pl-10" placeholder="Buscar complejo por nombre" value={search.text} onChange={search.onChange} aria-label="Buscar complejo" />
      </label>
      {list.loading && !list.data ? <Loading /> : !list.data?.items.length ? <Empty icon="building" title="No hay complejos con ese filtro" /> : (
        <>
          <ul className="grid gap-2 md:grid-cols-2 xl:hidden">
            {list.data.items.map((s) => (
              <li key={s.complex_id} className="card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><p className="truncate font-semibold text-white">{s.nombre}</p><p className="truncate text-xs text-slate-400">{s.responsable || 'Sin responsable'}</p></div>
                  <ComplexBadge activo={s.complex_activo} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2"><SubBadge estado={s.estado} />{s.plan && <span className="text-xs text-slate-400">{s.plan} · {money(s.importe_mensual, s.moneda)}</span>}</div>
                {s.id && <p className="num mt-2 text-xs text-slate-400">Vence {fmtDate(s.proximo_vencimiento)} · Último pago {fmtDate(s.ultimo_pago)} · Saldo <span className={Number(s.saldo) ? 'text-rose-300' : ''}>{money(s.saldo, s.moneda)}</span></p>}
                <button type="button" className="btn-ghost mt-3 min-h-[44px] w-full" onClick={() => setOpen(s.id ? { id: s.id } : { create: s })}>{s.id ? 'Gestionar' : 'Crear suscripción'}</button>
              </li>
            ))}
          </ul>
          <div className="table-wrap hidden xl:block">
            <table className="tbl">
              <thead><tr><th>Complejo</th><th>Responsable</th><th>Plan</th><th className="text-right">Mensual</th><th>Vencimiento</th><th>Último pago</th><th>Suscripción</th><th>Complejo</th><th className="text-right">Saldo</th><th /></tr></thead>
              <tbody>
                {list.data.items.map((s) => (
                  <tr key={s.complex_id}>
                    <td className="font-medium text-white">{s.nombre}</td>
                    <td className="max-w-[160px] truncate text-slate-400">{s.responsable || '—'}</td>
                    <td>{s.plan || '—'}</td>
                    <td className="num text-right">{s.id ? money(s.importe_mensual, s.moneda) : '—'}</td>
                    <td className="num">{s.id ? fmtDate(s.proximo_vencimiento) : '—'}</td>
                    <td className="num">{fmtDate(s.ultimo_pago)}</td>
                    <td><SubBadge estado={s.estado} /></td>
                    <td><ComplexBadge activo={s.complex_activo} /></td>
                    <td className={`num text-right ${Number(s.saldo) ? 'text-rose-300' : ''}`}>{s.id ? money(s.saldo, s.moneda) : '—'}</td>
                    <td className="text-right"><button type="button" className="btn-ghost min-h-[36px] whitespace-nowrap px-3 text-xs" onClick={() => setOpen(s.id ? { id: s.id } : { create: s })}>{s.id ? 'Gestionar' : 'Crear suscripción'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.data.pages > 1 && (
            <nav className="mt-3 flex items-center justify-between gap-2" aria-label="Paginación">
              <button type="button" className="btn-ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}><Icon name="back" />Anterior</button>
              <span className="num text-sm text-slate-400">Página {page} de {list.data.pages}</span>
              <button type="button" className="btn-ghost" disabled={page >= list.data.pages} onClick={() => setPage(page + 1)}>Siguiente<Icon name="arrow" /></button>
            </nav>
          )}
        </>
      )}

      <MercadoPagoConfig />
      <ContactConfig />

      {open?.create && <CreateSubscription complex={open.create} onClose={() => setOpen(null)} onDone={(id) => { list.reload(); setOpen({ id }); }} />}
      {open?.id && <SubscriptionDetail id={open.id} onClose={() => setOpen(null)} onChanged={list.reload} />}
    </>
  );
}

const firstOfMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };

function SubscriptionForm({ initial, onSubmit, busy, submitLabel, withStart }) {
  const [f, setF] = useState({ plan: 'Mensual', importe_mensual: '', moneda: 'ARS', dia_vencimiento: 10, dias_gracia: 0, observaciones: '', fecha_inicio: firstOfMonth(), ...initial });
  const set = (key) => (e) => setF({ ...f, [key]: e.target.value });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit({ ...f, importe_mensual: Number(f.importe_mensual), dia_vencimiento: Number(f.dia_vencimiento), dias_gracia: Number(f.dias_gracia) }); }}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Plan" className="col-span-2 sm:col-span-1"><input className="input" value={f.plan} onChange={set('plan')} maxLength={80} /></Field>
        <Field label="Importe mensual *"><input className="input num" type="number" inputMode="decimal" min="0" step="0.01" required value={f.importe_mensual} onChange={set('importe_mensual')} /></Field>
        <Field label="Moneda"><select className="input" value={f.moneda} onChange={set('moneda')}><option>ARS</option><option>USD</option></select></Field>
        {withStart && <Field label="Fecha de inicio *"><input className="input num" type="date" required value={f.fecha_inicio} onChange={set('fecha_inicio')} /></Field>}
        <Field label="Día de vencimiento"><input className="input num" type="number" inputMode="numeric" min="1" max="28" value={f.dia_vencimiento} onChange={set('dia_vencimiento')} /></Field>
        <Field label="Días de gracia"><input className="input num" type="number" inputMode="numeric" min="0" max="60" value={f.dias_gracia} onChange={set('dias_gracia')} /></Field>
      </div>
      <Field label="Observaciones administrativas"><textarea className="input min-h-[64px]" value={f.observaciones || ''} onChange={set('observaciones')} maxLength={1000} /></Field>
      <button className="btn-primary min-h-[48px] w-full sm:w-auto" disabled={busy}>{busy ? <Spinner /> : submitLabel}</button>
    </form>
  );
}

function CreateSubscription({ complex, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const submit = async (body) => {
    setBusy(true); setErr(null);
    try { const { data } = await api.post(`/admin/complexes/${complex.complex_id}/subscription`, body); toast('Suscripción creada'); onDone(data.id); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Nueva suscripción" subtitle={complex.nombre}>
      <p className="mb-4 text-xs text-slate-400">Se factura un período por mes desde la fecha de inicio. Si un período queda impago después del vencimiento (y de los días de gracia), el acceso del complejo se bloquea automáticamente.</p>
      <SubscriptionForm withStart onSubmit={submit} busy={busy} submitLabel="Crear suscripción" />
      <div className="mt-3"><ErrorBox error={err} /></div>
    </Modal>
  );
}

const reason = (q) => { const m = window.prompt(q); return m === null ? null : m.trim(); };

function SubscriptionDetail({ id, onClose, onChanged }) {
  const d = useApi(`/admin/subscriptions/${id}`);
  const [tab, setTab] = useState('resumen');
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [link, setLink] = useState(null);
  const toast = useToast();
  const s = d.data;
  const act = async (key, fn, msg) => {
    setBusy(key); setErr(null);
    try { const r = await fn(); if (msg) toast(msg); await d.reload(); onChanged(); return r; } catch (e) { setErr(e); return null; } finally { setBusy(null); }
  };
  const setEstado = (accion) => {
    const motivo = reason(`Motivo para ${accion.toLowerCase()} la suscripción:`);
    if (!motivo) return;
    act(accion, () => api.patch(`/admin/subscriptions/${id}/estado`, { accion, motivo }), 'Estado actualizado');
  };
  const setComplex = (activo) => {
    const motivo = reason(activo ? 'Motivo de la activación (opcional):' : 'Motivo de la desactivación del complejo:');
    if (motivo === null || (!activo && !motivo)) return;
    act('complejo', () => api.patch(`/admin/complexes/${s.complex_id}/activo`, { activo, motivo }), activo ? 'Complejo activado' : 'Complejo desactivado');
  };
  const makeLink = (period_id) => act('link', async () => {
    const { data } = await api.post(`/admin/subscriptions/${id}/payment-link`, { period_id });
    setLink(data);
    return data;
  });

  return (
    <Modal open onClose={onClose} title={s ? s.complex_nombre : 'Suscripción'} subtitle={s ? `${s.plan} · ${money(s.importe_mensual, s.moneda)} por mes · vence el día ${s.dia_vencimiento}` : undefined} wide>
      {!s ? <Loading /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <SubBadge estado={s.estado} /><ComplexBadge activo={s.complex_activo} />
            {s.bloqueo ? <Badge tone="rose">Acceso bloqueado · {s.bloqueo === 'DEUDA' ? 'por deuda' : s.bloqueo.toLowerCase()}</Badge> : <Badge tone="emerald">Acceso habilitado</Badge>}
            <span className="num ml-auto text-sm text-slate-300">Deuda acumulada <b className={s.deuda ? 'text-rose-300' : 'text-white'}>{money(s.deuda, s.moneda)}</b></span>
          </div>
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'resumen', label: 'Acciones' }, { key: 'periodos', label: 'Períodos', count: s.periods.length }, { key: 'pagos', label: 'Pagos', count: s.payments.length }, { key: 'editar', label: 'Editar' }, { key: 'historial', label: 'Historial', count: s.historial.length }]} />
          <ErrorBox error={err} />
          {tab === 'resumen' && (
            <div className="space-y-4">
              <div className="grid gap-2 sm:grid-cols-2">
                {['SUSPENDIDA', 'CANCELADA'].includes(s.estado)
                  ? <button type="button" className="btn-primary min-h-[48px]" disabled={Boolean(busy)} onClick={() => setEstado('REACTIVAR')}>Reactivar suscripción</button>
                  : <button type="button" className="btn-ghost min-h-[48px]" disabled={Boolean(busy)} onClick={() => setEstado('SUSPENDER')}>Suspender suscripción</button>}
                {s.estado !== 'CANCELADA' && <button type="button" className="btn-ghost min-h-[48px]" disabled={Boolean(busy)} onClick={() => setEstado('CANCELAR')}>Cancelar suscripción</button>}
                <button type="button" className="btn-ghost min-h-[48px]" disabled={Boolean(busy)} onClick={() => setComplex(!s.complex_activo)}>{s.complex_activo ? 'Desactivar complejo' : 'Activar complejo'}</button>
                <button type="button" className="btn-ghost min-h-[48px]" disabled={Boolean(busy) || !s.deuda} onClick={() => makeLink()}>{busy === 'link' ? <Spinner /> : 'Generar link de pago (Mercado Pago)'}</button>
              </div>
              {link && (
                <div className="rounded-xl border border-sky-400/30 bg-sky-400/10 p-3 text-sm">
                  <p className="text-sky-100">Link de pago del período {link.periodo} · {money(link.importe, link.moneda)}</p>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                    <input className="input num min-w-0 flex-1 text-xs" readOnly value={link.init_point} onFocus={(e) => e.target.select()} aria-label="Link de pago" />
                    <button type="button" className="btn-ghost min-h-[44px]" onClick={() => navigator.clipboard?.writeText(link.init_point).then(() => toast('Link copiado'))}>Copiar</button>
                  </div>
                </div>
              )}
              <ManualPayment sub={s} busy={busy === 'pago'} onPay={(body) => act('pago', () => api.post(`/admin/subscriptions/${id}/payments`, body), 'Pago registrado')} />
            </div>
          )}
          {tab === 'periodos' && (
            <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07]">
              {s.periods.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                  <span className="num text-white">{p.periodo} <span className="text-xs text-slate-500">vence {fmtDate(p.vencimiento)}</span></span>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="num text-slate-300">{money(p.pagado, s.moneda)} / {money(p.importe, s.moneda)}</span>
                    <Badge tone={p.estado === 'PAGADO' ? 'emerald' : p.estado === 'BONIFICADO' ? 'sky' : 'amber'}>{p.estado === 'PENDIENTE' ? 'Pendiente' : p.estado === 'PAGADO' ? 'Pagado' : 'Bonificado'}</Badge>
                    {p.estado === 'PENDIENTE' && <button type="button" className="btn-ghost h-9 px-3 text-xs" disabled={Boolean(busy)} onClick={() => makeLink(p.id)}>Link de pago</button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {tab === 'pagos' && (s.payments.length === 0 ? <Empty icon="inbox" title="Sin pagos registrados" /> : (
            <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07]">
              {s.payments.map((p) => (
                <li key={p.id} className="px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="num text-white">{money(p.importe, p.moneda)} <span className="text-xs text-slate-500">· {p.periodo || 'sin período'} · {fmtDateTime(p.fecha)}</span></span>
                    <Badge tone={PAGO_ESTADO[p.estado]}>{p.estado}</Badge>
                  </div>
                  <p className="mt-0.5 break-words text-xs text-slate-400">{p.medio.replace('_', ' ')}{p.referencia ? ` · ${p.referencia}` : ''}{p.mp_payment_id ? ` · MP ${p.mp_payment_id}` : ''}{p.registrado_por ? ` · registró ${p.registrado_por}` : ''}{p.observaciones ? ` · ${p.observaciones}` : ''}</p>
                </li>
              ))}
            </ul>
          ))}
          {tab === 'editar' && (
            <SubscriptionForm initial={{ plan: s.plan, importe_mensual: s.importe_mensual, moneda: s.moneda, dia_vencimiento: s.dia_vencimiento, dias_gracia: s.dias_gracia, observaciones: s.observaciones || '' }}
              busy={busy === 'editar'} submitLabel="Guardar cambios"
              onSubmit={(body) => act('editar', () => api.put(`/admin/subscriptions/${id}`, body), 'Suscripción actualizada')} />
          )}
          {tab === 'historial' && (
            <ul className="space-y-2">
              {s.historial.map((h, i) => (
                <li key={i} className="rounded-xl bg-white/[0.03] px-3 py-2 text-sm">
                  <div className="flex flex-wrap justify-between gap-2"><span className="font-medium text-white">{h.accion.replace(/_/g, ' ')}</span><span className="num text-xs text-slate-500">{fmtDateTime(h.created_at)}</span></div>
                  <p className="break-words text-xs text-slate-400">
                    {h.usuario || 'Sistema'}{h.estado_anterior || h.estado_nuevo ? ` · ${h.estado_anterior || '—'} → ${h.estado_nuevo || '—'}` : ''}{h.detalle?.motivo ? ` · ${h.detalle.motivo}` : ''}{h.ip ? ` · IP ${h.ip}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}

function ManualPayment({ sub, onPay, busy }) {
  const pendientes = sub.periods.filter((p) => p.estado === 'PENDIENTE');
  const [f, setF] = useState({ period_id: '', importe: '', medio: 'TRANSFERENCIA', fecha: new Date().toISOString().slice(0, 10), referencia: '', observaciones: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const period = pendientes.find((p) => String(p.id) === String(f.period_id)) || pendientes.at(-1);
  if (!pendientes.length) return <p className="rounded-xl bg-emerald-400/10 px-3 py-2 text-sm text-emerald-200">No hay períodos con saldo pendiente.</p>;
  return (
    <form className="rounded-2xl border border-white/[0.07] p-4" onSubmit={async (e) => {
      e.preventDefault();
      const ok = await onPay({ ...f, period_id: period.id, importe: Number(f.importe || Number(period.importe) - Number(period.pagado)) });
      if (ok) setF({ ...f, importe: '', referencia: '', observaciones: '' });
    }}>
      <h3 className="mb-3 font-semibold text-white">Registrar pago manual</h3>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Período" className="col-span-2 sm:col-span-1">
          <select className="input" value={period.id} onChange={set('period_id')}>
            {[...pendientes].reverse().map((p) => <option key={p.id} value={p.id}>{p.periodo} · saldo {money(Number(p.importe) - Number(p.pagado), sub.moneda)}</option>)}
          </select>
        </Field>
        <Field label="Importe"><input className="input num" type="number" inputMode="decimal" min="0.01" step="0.01" placeholder={String(Number(period.importe) - Number(period.pagado))} value={f.importe} onChange={set('importe')} /></Field>
        <Field label="Medio"><select className="input" value={f.medio} onChange={set('medio')}><option value="TRANSFERENCIA">Transferencia</option><option value="EFECTIVO">Efectivo</option><option value="OTRO">Otro</option></select></Field>
        <Field label="Fecha"><input className="input num" type="date" value={f.fecha} onChange={set('fecha')} max={new Date().toISOString().slice(0, 10)} /></Field>
        <Field label="Referencia"><input className="input" value={f.referencia} onChange={set('referencia')} maxLength={120} placeholder="N° de operación" /></Field>
        <Field label="Observaciones" className="col-span-2 sm:col-span-1"><input className="input" value={f.observaciones} onChange={set('observaciones')} maxLength={500} /></Field>
      </div>
      <button className="btn-primary mt-3 min-h-[48px] w-full sm:w-auto" disabled={busy}>{busy ? <Spinner /> : 'Registrar pago'}</button>
    </form>
  );
}

function MercadoPagoConfig() {
  const st = useApi('/admin/mercadopago');
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const c = st.data?.cuenta;
  const run = async (key, fn) => { setBusy(key); setErr(null); try { await fn(); } catch (e) { setErr(e); } finally { setBusy(null); } };
  const connect = () => run('connect', async () => { const { data } = await api.post('/admin/mercadopago/connect'); window.location.assign(data.url); });
  const tone = { CONECTADA: 'emerald', REVOCADA: 'rose', ERROR: 'amber' };
  return (
    <section className="card mt-8 p-4 sm:p-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-semibold text-white">Configuración de Mercado Pago</h2>
          <p className="text-xs text-slate-400">La cuenta vinculada recibe los pagos de las suscripciones. Los tokens se guardan cifrados en el servidor y nunca se muestran.</p>
        </div>
        {c ? <Badge tone={tone[c.estado]}>{c.estado === 'CONECTADA' ? 'Conectada' : c.estado === 'REVOCADA' ? 'Autorización revocada' : 'Con error'}</Badge> : <Badge>Sin vincular</Badge>}
      </div>
      <ErrorBox error={st.error || err} />
      {st.data && !st.data.configurado && <p className="mt-3 rounded-xl bg-amber-400/10 px-3 py-2 text-sm text-amber-100">Faltan las credenciales de la aplicación en el servidor (MP_CLIENT_ID, MP_CLIENT_SECRET, MP_REDIRECT_URI).</p>}
      {c && (
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-slate-500">Cuenta (user id)</dt><dd className="num text-white">{c.mp_user_id}</dd></div>
          <div><dt className="text-xs text-slate-500">Modo</dt><dd className="text-white">{c.live_mode ? 'Producción' : 'Prueba'}</dd></div>
          <div><dt className="text-xs text-slate-500">Vinculada</dt><dd className="text-white">{fmtDateTime(c.linked_at)}{c.vinculada_por ? ` · ${c.vinculada_por}` : ''}</dd></div>
          <div><dt className="text-xs text-slate-500">Token vence</dt><dd className="text-white">{fmtDate(c.expires_at)}{c.renovable === false ? ' · sin renovación automática' : ' · se renueva solo'}</dd></div>
          {c.ultimo_error && <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Último error</dt><dd className="break-words text-rose-200">{c.ultimo_error}</dd></div>}
        </dl>
      )}
      {st.data && (
        <div className="mt-4 space-y-1 break-all rounded-xl bg-white/[0.03] px-3 py-2 text-xs text-slate-400">
          <p>URL de redirección (cargala igual en tu aplicación de Mercado Pago): <span className="num text-slate-200">{st.data.redirect_uri || 'sin configurar'}</span></p>
          <p>URL de notificaciones: <span className="num text-slate-200">{st.data.notification_url || 'configurá PUBLIC_BASE_URL (https)'}</span> · firma {st.data.firma_webhook ? 'verificada' : 'sin MP_WEBHOOK_SECRET'}</p>
        </div>
      )}
      <div className="mt-4 grid gap-2 sm:flex">
        <button type="button" className="btn-primary min-h-[48px]" disabled={Boolean(busy) || !st.data?.configurado} onClick={connect}>{busy === 'connect' ? <Spinner /> : c ? 'Volver a vincular' : 'VINCULAR MERCADO PAGO'}</button>
        {c && <button type="button" className="btn-ghost min-h-[48px]" disabled={Boolean(busy)} onClick={() => run('refresh', async () => { await api.post('/admin/mercadopago/refresh'); toast('Token renovado'); st.reload(); })}>{busy === 'refresh' ? <Spinner /> : 'Renovar token'}</button>}
        {c && <button type="button" className="btn-ghost min-h-[48px] text-rose-300" disabled={Boolean(busy)} onClick={() => window.confirm('¿Desvincular la cuenta de Mercado Pago? Los complejos no podrán pagar online hasta volver a vincularla.') && run('unlink', async () => { await api.delete('/admin/mercadopago'); toast('Cuenta desvinculada'); st.reload(); })}>Desvincular</button>}
      </div>
    </section>
  );
}

function ContactConfig() {
  const st = useApi('/admin/platform-settings');
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  useEffect(() => { if (st.data) setF({ contacto_nombre: st.data.contacto_nombre || '', contacto_email: st.data.contacto_email || '', contacto_whatsapp: st.data.contacto_whatsapp || '' }); }, [st.data]);
  if (!f) return null;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="card mt-4 p-4 sm:p-6" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null);
      try { await api.put('/admin/platform-settings', f); toast('Contacto guardado'); } catch (e2) { setErr(e2); } finally { setBusy(false); }
    }}>
      <h2 className="font-semibold text-white">Contacto para clientes bloqueados</h2>
      <p className="mb-3 text-xs text-slate-400">Es el que muestra el botón «Contactar al administrador» del aviso de suscripción. Sin email ni WhatsApp, el botón no aparece.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Nombre"><input className="input" value={f.contacto_nombre} onChange={set('contacto_nombre')} maxLength={120} /></Field>
        <Field label="Email"><input className="input" type="email" inputMode="email" value={f.contacto_email} onChange={set('contacto_email')} maxLength={160} /></Field>
        <Field label="WhatsApp (con código de país)"><input className="input num" type="tel" inputMode="tel" value={f.contacto_whatsapp} onChange={set('contacto_whatsapp')} maxLength={30} placeholder="+54 9 11 …" /></Field>
      </div>
      <div className="mt-3"><ErrorBox error={err} /></div>
      <button className="btn-primary mt-3 min-h-[48px] w-full sm:w-auto" disabled={busy}>{busy ? <Spinner /> : 'Guardar contacto'}</button>
    </form>
  );
}
