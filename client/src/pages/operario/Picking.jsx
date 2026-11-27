import { useState } from 'react';
import { useApi, useOrderEvents } from '../../hooks/useApi';
import OrderDetail from '../../components/OrderDetail';
import Icon from '../../components/Icon';
import { Badge, Empty, Loading, StatusBadge } from '../../components/ui';
import { fmtDateTime } from '../../utils/format';

/** Cola de trabajo del operario: pedidos aprobados y en picking, con objetivos táctiles grandes. */
export default function Picking() {
  const aprobados = useApi('/orders', { params: { estado: 'APROBADO' } });
  const enPicking = useApi('/orders', { params: { estado: 'EN_PICKING' } });
  const [open, setOpen] = useState(null);
  const reload = () => { aprobados.reload(); enPicking.reload(); };
  const live = useOrderEvents(reload);

  const Section = ({ title, q, hint }) => (
    <section className="mb-8">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-lg font-semibold text-white">{title}</h2>
        <span className="num text-sm text-slate-400">{q.data?.length ?? '…'}</span>
      </div>
      {q.loading && !q.data ? <Loading /> : q.data?.length === 0 ? <Empty icon="check" title="Nada por acá">{hint}</Empty> : (
        <ul className="grid gap-3 md:grid-cols-2">
          {q.data?.map((o) => (
            <li key={o.id}>
              <button onClick={() => setOpen(o.id)} className="card flex min-h-[96px] w-full items-center gap-4 p-5 text-left transition-[transform,background-color] duration-150 ease-out hover:bg-ink-850 active:scale-[0.98]">
                <span className="num text-3xl font-bold text-brand-300">#{o.id}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-semibold text-white">{o.razon_social || o.cliente}</span>
                  <span className="block text-sm text-slate-400">{o.canal} · {o.items} ítems · {fmtDateTime(o.created_at)}</span>
                </span>
                <StatusBadge estado={o.estado} />
                <Icon name="arrow" className="h-6 w-6 shrink-0 text-slate-500" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Picking</h1>
        <Badge tone={live ? 'emerald' : 'slate'}><span className={`h-1.5 w-1.5 rounded-full ${live ? 'animate-pulse-dot bg-emerald-400' : 'bg-slate-500'}`} />{live ? 'En vivo' : 'Offline'}</Badge>
      </div>
      {/* Se invoca como función (no <Section/>) para no remontar la lista en cada render */}
      {Section({ title: 'En picking', q: enPicking, hint: 'No hay pedidos en preparación.' })}
      {Section({ title: 'Listos para iniciar', q: aprobados, hint: 'Cuando un admin apruebe un pedido aparecerá acá.' })}
      {open && <OrderDetail id={open} bigButtons onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}
