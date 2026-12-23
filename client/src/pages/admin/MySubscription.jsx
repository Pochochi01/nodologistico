import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { Badge, Empty, ErrorBox, Loading, PageHeader, Spinner, Stat } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';
import { SUB_ESTADO } from '../superadmin/Subscriptions';

/** The complex's own subscription (its administrator only): state, debt, periods, payments and online payment. */
export default function MySubscription() {
  const d = useApi('/subscription');
  const [sp] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const s = d.data?.suscripcion;
  const money = (v) => (s?.moneda === 'USD' ? `USD ${fmtNum(v)}` : fmtMoney(v));
  const pay = async (period_id) => {
    const win = window.open('', '_blank'); // opened by the click itself (popup blockers)
    setBusy(true); setErr(null);
    try { const { data } = await api.post('/subscription/pay', { period_id }); if (win) win.location.href = data.init_point; else window.location.assign(data.init_point); }
    catch (e) { win?.close(); setErr(e); } finally { setBusy(false); }
  };
  const back = sp.get('pago');
  return (
    <>
      <PageHeader title="Mi suscripción" subtitle="Estado de la suscripción del complejo a NodoLogístico y sus pagos." />
      {back && (
        <p className={`mb-4 rounded-xl px-4 py-3 text-sm ${back === 'ok' ? 'bg-emerald-400/10 text-emerald-200' : back === 'pendiente' ? 'bg-amber-400/10 text-amber-100' : 'bg-rose-400/10 text-rose-200'}`} role="status">
          {back === 'ok' ? 'Mercado Pago informó el pago. Se acredita en cuanto lo confirma (puede demorar unos minutos).' : back === 'pendiente' ? 'El pago quedó pendiente en Mercado Pago: se acredita cuando se apruebe.' : 'El pago no se completó.'}
        </p>
      )}
      <ErrorBox error={d.error || err} />
      {d.loading && !d.data ? <Loading /> : !s ? <Empty icon="tag" title="El complejo no tiene una suscripción configurada" /> : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Estado" value={SUB_ESTADO[s.estado].label} accent={s.estado === 'ACTIVA' ? 'text-emerald-300' : s.estado === 'PENDIENTE_PAGO' ? 'text-amber-300' : 'text-rose-300'} />
            <Stat label="Plan" value={s.plan} hint={`${money(s.importe_mensual)} por mes`} />
            <Stat label="Vencimiento" value={`Día ${s.dia_vencimiento}`} hint="de cada mes" />
            <Stat label="Saldo pendiente" value={money(d.data.deuda)} accent={d.data.deuda ? 'text-rose-300' : 'text-white'} />
          </div>
          {d.data.deuda > 0 && (
            <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-slate-300">{d.data.pago_online ? 'Podés pagar online con Mercado Pago. El acceso se regulariza en cuanto el pago se confirma.' : 'El pago online no está disponible. Comunicate con el administrador general.'}</p>
              {d.data.pago_online && <button type="button" className="btn-primary min-h-[48px] shrink-0" onClick={() => pay()} disabled={busy}>{busy ? <Spinner /> : 'Pagar con Mercado Pago'}</button>}
            </div>
          )}
          <section>
            <h2 className="mb-2 font-semibold text-white">Períodos</h2>
            <ul className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.07]">
              {d.data.periods.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <span className="num text-white">{p.periodo} <span className="text-xs text-slate-500">vence {fmtDate(p.vencimiento)}</span></span>
                  <span className="flex items-center gap-2"><span className="num text-slate-300">{money(p.pagado)} / {money(p.importe)}</span>
                    <Badge tone={p.estado === 'PENDIENTE' ? 'amber' : 'emerald'}>{p.estado === 'PENDIENTE' ? 'Pendiente' : 'Pagado'}</Badge></span>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h2 className="mb-2 font-semibold text-white">Pagos</h2>
            {d.data.payments.length === 0 ? <Empty icon="inbox" title="Sin pagos registrados" /> : (
              <ul className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.07]">
                {d.data.payments.map((p, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                    <span className="num text-white">{money(p.importe)} <span className="text-xs text-slate-500">· {fmtDateTime(p.fecha)} · {p.medio.replace('_', ' ')}</span></span>
                    <Badge tone={p.estado === 'APROBADO' ? 'emerald' : p.estado === 'PENDIENTE' ? 'amber' : 'rose'}>{p.estado}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {d.data.contacto && <p className="text-xs text-slate-400">Consultas: {[d.data.contacto.nombre, d.data.contacto.email, d.data.contacto.whatsapp].filter(Boolean).join(' · ')}</p>}
        </div>
      )}
    </>
  );
}
