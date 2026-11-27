import { useState } from 'react';
import { useApi, useOrderEvents } from '../../hooks/useApi';
import OrderDetail from '../../components/OrderDetail';
import { Empty, Loading, PageHeader, StatusBadge } from '../../components/ui';
import { ESTADOS, fmtDateTime, fmtMoney } from '../../utils/format';

const STEPS = Object.keys(ESTADOS);

export default function MyOrders() {
  const { data, loading, reload } = useApi('/orders');
  const [open, setOpen] = useState(null);
  useOrderEvents(reload);
  return (
    <>
      <PageHeader title="Mis pedidos" subtitle="El estado se actualiza solo a medida que el depósito avanza." />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="cart" title="Todavía no hiciste pedidos" /> : (
        <ul className="space-y-3">
          {data?.map((o) => {
            const step = STEPS.indexOf(o.estado);
            return (
              <li key={o.id}>
                <button onClick={() => setOpen(o.id)} className="card w-full p-5 text-left transition-colors duration-150 hover:bg-ink-850">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div><span className="num font-semibold text-white">#{o.id}</span><span className="ml-3 text-sm text-slate-400">{fmtDateTime(o.created_at)}</span></div>
                    <div className="flex items-center gap-3"><StatusBadge estado={o.estado} /><span className="num font-semibold text-white">{fmtMoney(o.total)}</span></div>
                  </div>
                  <div className="mt-4 grid grid-cols-4 gap-1.5" aria-label={`Progreso: ${ESTADOS[o.estado].label}`}>
                    {STEPS.map((s, i) => <span key={s} className={`h-1.5 rounded-full transition-colors duration-500 ${i <= step ? 'bg-brand-400' : 'bg-white/10'}`} />)}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {open && <OrderDetail id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
