import { useState } from 'react';
import { api } from '../services/api';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import { ErrorBox, Loading, Modal, Spinner, StatusBadge, useToast } from './ui';
import { NEXT_ACTION, fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../utils/format';

/** Detalle de pedido: líneas, asignación de lotes FEFO, confirmación de picking y avance de estado. */
export default function OrderDetail({ id, onClose, onChanged, bigButtons = false }) {
  const { user } = useAuth();
  const { data: o, loading, error, reload } = useApi(`/orders/${id}`);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const { can } = useAuth();
  const isStaff = user.rol !== 'CLIENTE';
  const [cancelling, setCancelling] = useState(false);
  const [motivo, setMotivo] = useState('');
  const canAdvance = isStaff && o && NEXT_ACTION[o.estado] && !(o.estado === 'PENDIENTE' && user.rol === 'OPERARIO');
  const allocs = o?.items.flatMap((i) => i.asignaciones.map((a) => ({ ...a, producto: i.nombre_producto, sku: i.sku, um: i.unidad_medida }))) || [];
  const pending = allocs.filter((a) => !a.pickeado).length;

  const advance = async () => {
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post(`/orders/${id}/advance`);
      toast(`Pedido #${id} → ${data.estado.replace('_', ' ').toLowerCase()}`);
      await reload(); onChanged?.();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const togglePick = async (a) => {
    try {
      await api.patch(`/orders/${id}/allocations/${a.id}`, { pickeado: !a.pickeado });
      reload();
    } catch (e) { toast(e.message, 'rose'); }
  };

  return (
    <Modal open onClose={onClose} title={`Pedido #${id}`} wide>
      {loading && !o ? <Loading /> : <ErrorBox error={error} />}
      {o && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <StatusBadge estado={o.estado} />
            <span className="text-slate-300">{o.razon_social || o.cliente}</span>
            <span className="text-slate-500">{o.canal}</span>
            <span className="text-slate-500">{fmtDateTime(o.created_at)}</span>
          </div>

          {['APROBADO', 'EN_PICKING', 'EXPEDIDO'].includes(o.estado) && allocs.length ? (
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-semibold text-white">Lista de picking <span className="text-sm font-normal text-slate-500">· en orden de recorrido</span></h3>
                <span className="flex items-center gap-3">
                  {o.estado === 'EN_PICKING' && <span className="num text-sm text-slate-400">{allocs.length - pending}/{allocs.length}</span>}
                  {isStaff && <a href={`/imprimir/pedido/${o.id}/picking`} target="_blank" rel="noreferrer" className="text-sm text-brand-400 hover:text-brand-300">Imprimir</a>}
                </span>
              </div>
              <ul className="space-y-2">
                {allocs.map((a) => (
                  <li key={a.id}>
                    <button
                      disabled={!isStaff || o.estado !== 'EN_PICKING'}
                      onClick={() => togglePick(a)}
                      className={`flex w-full items-center gap-4 rounded-2xl border px-4 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.99] ${bigButtons ? 'min-h-[80px]' : 'min-h-[60px]'} ${
                        a.pickeado ? 'border-emerald-400/30 bg-emerald-400/10' : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.05]'}`}
                    >
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${a.pickeado ? 'bg-emerald-400 text-ink-950' : 'border border-white/15 text-transparent'}`}>
                        <Icon name="check" className="h-5 w-5" strokeWidth={2.5} />
                      </span>
                      <span className="num w-28 shrink-0 text-base font-semibold text-brand-300 sm:text-lg">{a.ubicacion_rack}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-white">{a.producto}</span>
                        <span className="num block text-xs text-slate-400">Lote {a.numero_lote} · vence {fmtDate(a.fecha_vencimiento)}</span>
                        {a.pasillo && <span className="num block text-xs text-slate-500">Pasillo {a.pasillo} · Módulo {a.modulo} · Nivel {a.nivel} · Posición {a.posicion}</span>}
                      </span>
                      <span className="num shrink-0 text-xl font-semibold text-white">{fmtNum(a.cantidad)}<span className="ml-1 text-xs text-slate-500">{a.um}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Producto</th><th className="text-right">Cant.</th><th className="text-right">P. unit.</th><th className="text-right">Subtotal</th></tr></thead>
              <tbody>
                {o.items.map((i) => (
                  <tr key={i.id}>
                    <td><span className="font-medium text-white">{i.nombre_producto}</span><span className="num ml-2 text-xs text-slate-500">{i.sku}</span></td>
                    <td className="num text-right">{fmtNum(i.cantidad_solicitada)}</td>
                    <td className="num text-right">{fmtMoney(i.precio_unitario)}</td>
                    <td className="num text-right">{fmtMoney(i.subtotal)}</td>
                  </tr>
                ))}
                <tr><td colSpan={3} className="text-right font-semibold text-white">Total</td><td className="num text-right text-lg font-semibold text-brand-300">{fmtMoney(o.total)}</td></tr>
              </tbody>
            </table>
          </section>

          {o.estado === 'APROBADO' && allocs.length > 0 && (
            <p className="text-xs text-slate-400">Stock reservado según la política del complejo: sigue en estantería pero ya no está disponible para otros pedidos.</p>
          )}
          <ErrorBox error={err} />
          {canAdvance && (
            <button className={`btn-primary w-full ${bigButtons ? 'btn-xl' : 'min-h-[52px]'}`} disabled={busy || (o.estado === 'EN_PICKING' && pending > 0)} onClick={advance}>
              {busy ? <Spinner /> : o.estado === 'EN_PICKING' && pending > 0 ? `Confirmá ${pending} posiciones para expedir` : NEXT_ACTION[o.estado]}
            </button>
          )}
          {isStaff && o.estado === 'EXPEDIDO' && (
            <a href={`/imprimir/pedido/${o.id}/remito`} target="_blank" rel="noreferrer" className="btn-ghost w-full">Imprimir remito</a>
          )}
          {can('pedidos.cancelar') && !['EXPEDIDO', 'CANCELADO'].includes(o.estado) && !cancelling && (
            <button className="btn-danger w-full" onClick={() => setCancelling(true)}>Cancelar pedido{o.estado !== 'PENDIENTE' ? ' y liberar reservas' : ''}</button>
          )}
          {cancelling && (
            <form className="flex flex-col gap-2 rounded-2xl border border-rose-500/20 p-4 sm:flex-row" onSubmit={async (e) => {
              e.preventDefault(); setBusy(true); setErr(null);
              try { await api.post(`/orders/${id}/cancel`, { motivo }); toast(`Pedido #${id} cancelado`); setCancelling(false); await reload(); onChanged?.(); }
              catch (e2) { setErr(e2); } finally { setBusy(false); }
            }}>
              <input className="input" required autoFocus placeholder="Motivo de la cancelación" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              <button className="btn-danger shrink-0" disabled={busy || !motivo.trim()}>Confirmar</button>
              <button type="button" className="btn-ghost shrink-0" onClick={() => setCancelling(false)}>Volver</button>
            </form>
          )}
        </div>
      )}
    </Modal>
  );
}
