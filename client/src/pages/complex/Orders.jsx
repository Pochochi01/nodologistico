import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi, useOrderEvents } from '../../hooks/useApi';
import { Badge, Empty, ErrorBox, Loading, PageHeader, StatusBadge, useToast } from '../../components/ui';
import OrderDetail from '../../components/OrderDetail';
import NewOrderModal from '../../components/NewOrderModal';
import Icon from '../../components/Icon';
import { ESTADOS, fmtDateTime, fmtMoney } from '../../utils/format';

export default function Orders() {
  const [params, setParams] = useSearchParams();
  const estado = params.get('estado') || '';
  const { data, loading, error, reload } = useApi('/orders', { params: estado ? { estado } : {} });
  const [open, setOpen] = useState(null);
  const [creating, setCreating] = useState(false);
  const [flash, setFlash] = useState(new Set());
  const toast = useToast();

  const live = useOrderEvents((ev) => {
    if (ev.type === 'created') toast(`Nuevo pedido #${ev.id}`);
    setFlash((s) => new Set(s).add(ev.id));
    setTimeout(() => setFlash((s) => { const n = new Set(s); n.delete(ev.id); return n; }), 1600);
    reload();
  });

  return (
    <>
      <PageHeader
        title="Pedidos"
        subtitle="Se actualizan en tiempo real cuando clientes u operarios los modifican."
        actions={(
          <>
            <Badge tone={live ? 'emerald' : 'slate'}><span className={`h-1.5 w-1.5 rounded-full ${live ? 'animate-pulse-dot bg-emerald-400' : 'bg-slate-500'}`} />{live ? 'En vivo' : 'Reconectando…'}</Badge>
            <button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />Cargar pedido</button>
          </>
        )}
      />

      <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0" role="tablist">
        {[['', 'Todos'], ...Object.entries(ESTADOS).map(([k, v]) => [k, v.label])].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={estado === k} onClick={() => setParams(k ? { estado: k } : {})}
            className={`min-h-[40px] shrink-0 rounded-xl px-4 text-sm font-medium transition-colors duration-150 ${estado === k ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>
            {l}
          </button>
        ))}
      </div>

      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="cart" title="No hay pedidos">Los pedidos de los clientes aparecerán acá.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>#</th><th>Cliente</th><th>Canal</th><th>Estado</th><th className="text-right">Ítems</th><th className="text-right">Total</th><th>Fecha</th></tr></thead>
            <tbody>
              {data?.map((o) => (
                <tr key={o.id} onClick={() => setOpen(o.id)} className={`cursor-pointer ${flash.has(o.id) ? 'bg-brand-400/10' : ''}`}>
                  <td className="num text-slate-400">{o.id}</td>
                  <td className="font-medium text-white">{o.razon_social || o.cliente}</td>
                  <td className="text-slate-300">{o.canal}</td>
                  <td><StatusBadge estado={o.estado} /></td>
                  <td className="num text-right">{o.items}</td>
                  <td className="num text-right">{fmtMoney(o.total)}</td>
                  <td className="text-slate-400">{fmtDateTime(o.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <OrderDetail id={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {creating && <NewOrderModal onClose={() => setCreating(false)} onCreated={() => { setCreating(false); reload(); }} />}
    </>
  );
}
