import { useMemo, useState } from 'react';
import { api } from '../services/api';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, QtyStepper, Spinner, Tabs, useToast } from './ui';
import { TIPO_ORIGEN, fmtDateTime, fmtNum } from '../utils/format';
import { smartFilter } from '../utils/search';

/**
 * Goods re-entry  Point of sale → Depot.
 *  - "By article": products from the PV stock (limit = PV stock).
 *  - "By replenishment": choose a received replenishment and return all or part of it
 *    (limit per line = received − already returned, and never more than the current PV stock).
 * The server validates everything again (stock, limits, permissions, reason) inside a transaction.
 * `initial`: { modalidad, transfer_id, point_of_sale_id } to open it from a transfer's detail.
 */
export default function ReturnForm({ onClose, onCreated, initial }) {
  const { user, activeComplex } = useAuth();
  const isPv = user.rol === 'PUNTO_VENTA';
  const [modalidad, setModalidad] = useState(initial?.modalidad || 'ARTICULO');
  const posList = useApi('/points-of-sale', { skip: isPv });
  const [posId, setPosId] = useState(String(isPv ? user.point_of_sale_id : initial?.point_of_sale_id || ''));
  const reasons = useApi('/return-reasons');
  const stock = useApi(posId && modalidad === 'ARTICULO' ? `/points-of-sale/${posId}/stock` : null, { skip: !posId || modalidad !== 'ARTICULO', params: { asignados: 1 } });
  const transfers = useApi(posId && modalidad === 'REPOSICION' ? '/returns/returnable-transfers' : null,
    { skip: !posId || modalidad !== 'REPOSICION', params: { point_of_sale_id: posId } });
  const [transferId, setTransferId] = useState(initial?.transfer_id ? String(initial.transfer_id) : '');
  const [qty, setQty] = useState({});
  const [reasonId, setReasonId] = useState('');
  const [obs, setObs] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();

  const transfer = transfers.data?.find((t) => String(t.id) === transferId);
  // Available lines: by article = products with stock; by replenishment = lines with something returnable
  const lines = useMemo(() => (modalidad === 'ARTICULO'
    ? (stock.data || []).filter((p) => p.stock_actual > 0).map((p) => ({ product_id: p.product_id, nombre_producto: p.nombre_producto, sku: p.sku, maximo: p.stock_actual, stock_pv: p.stock_actual }))
    : (transfer?.lineas || [])), [modalidad, stock.data, transfer]);
  const rows = useMemo(() => smartFilter(lines, search, (l) => [l.nombre_producto, l.sku]), [lines, search]);
  const items = Object.entries(qty).filter(([, q]) => q > 0).map(([id, q]) => ({ product_id: Number(id), cantidad: q }));
  const unidades = items.reduce((a, i) => a + i.cantidad, 0);
  const reason = reasons.data?.find((r) => String(r.id) === reasonId);
  const needsObs = Boolean(reason?.requiere_observacion) && !obs.trim();

  const switchMode = (m) => { setModalidad(m); setQty({}); setSearch(''); setErr(null); };
  const returnAll = () => setQty(Object.fromEntries(lines.filter((l) => l.maximo > 0).map((l) => [l.product_id, l.maximo])));

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post('/returns', {
        modalidad, reason_id: Number(reasonId), observaciones: obs.trim() || undefined, items,
        ...(modalidad === 'REPOSICION' ? { transfer_id: Number(transferId) } : {}),
        ...(isPv ? {} : { point_of_sale_id: Number(posId) }),
      });
      toast(`${data.numero}: ${fmtNum(data.unidades)} unidades reingresadas al depósito${data.transfer_estado ? ` · reposición ${data.transfer_estado === 'DEVUELTO' ? 'devuelta' : data.transfer_estado === 'CERRADO' ? 'cerrada' : 'parcialmente devuelta'}` : ''}`);
      onCreated?.(data);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title="Reingresar mercadería al depósito" wide>
      <div className="space-y-4">
        <Tabs value={modalidad} onChange={switchMode} tabs={[{ key: 'ARTICULO', label: 'Por artículo' }, { key: 'REPOSICION', label: 'Por reposición recibida' }]} />

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Punto de venta origen">
            {isPv ? <input className="input" disabled value={`${user.pos_codigo || ''} · ${user.pos_nombre || ''}`} /> : (
              <select className="input" value={posId} onChange={(e) => { setPosId(e.target.value); setQty({}); setTransferId(''); }}>
                <option value="">Seleccionar…</option>
                {posList.data?.filter((p) => p.activo).map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}</option>)}
              </select>
            )}
          </Field>
          <Field label="Depósito destino"><input className="input" disabled value={activeComplex?.nombre || 'Depósito del complejo'} /></Field>
        </div>

        {posId && modalidad === 'REPOSICION' && (transfers.loading && !transfers.data ? <Loading /> : (
          <Field label="Reposición a devolver">
            <select className="input" value={transferId} onChange={(e) => { setTransferId(e.target.value); setQty({}); }}>
              <option value="">{transfers.data?.length ? 'Seleccionar…' : 'No hay reposiciones recibidas con unidades para devolver'}</option>
              {transfers.data?.map((t) => (
                <option key={t.id} value={t.id}>{t.numero} · {TIPO_ORIGEN[t.tipo_origen].short} · recibida {fmtDateTime(t.fecha_recepcion)}{t.estado !== 'RECIBIDO' ? ` · ${t.estado === 'CERRADO' ? 'cerrada' : 'parcialmente devuelta'}` : ''}</option>
              ))}
            </select>
          </Field>
        ))}

        {posId && (modalidad === 'ARTICULO' || transfer) && ((modalidad === 'ARTICULO' && stock.loading && !stock.data) ? <Loading /> : lines.length === 0 ? (
          <Empty icon="inbox" title="Nada para reingresar">{modalidad === 'ARTICULO' ? 'El punto de venta no tiene stock de productos asignados.' : 'Esta reposición ya fue devuelta por completo.'}</Empty>
        ) : (
          <>
            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="relative flex-1">
                <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input className="input pl-10" placeholder="Buscar producto" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar producto" />
              </label>
              {modalidad === 'REPOSICION' && <button type="button" className="btn-ghost" onClick={returnAll}>Devolver todo lo posible</button>}
            </div>
            <ul className="max-h-[40vh] space-y-2 overflow-y-auto pr-1">
              {rows.map((l) => (
                <li key={l.product_id} className={`flex flex-col gap-3 rounded-2xl border p-3 sm:flex-row sm:items-center ${qty[l.product_id] ? 'border-brand-400/40 bg-brand-400/[0.04]' : 'border-white/[0.07]'}`}>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-white">{l.nombre_producto}</p>
                    <p className="num text-xs text-slate-500">
                      {l.sku} · stock PV {fmtNum(l.stock_pv)}
                      {modalidad === 'REPOSICION' && ` · enviado ${fmtNum(l.enviada)} · recibido ${fmtNum(l.recibida)} · ya devuelto ${fmtNum(l.devuelta)}`}
                    </p>
                    {modalidad === 'REPOSICION' && l.maximo < l.recibida - l.devuelta && (
                      <p className="text-xs text-amber-300">Máximo {fmtNum(l.maximo)}: el punto de venta ya vendió parte de lo recibido.</p>
                    )}
                  </div>
                  <div className="sm:w-44">
                    {l.maximo > 0
                      ? <QtyStepper value={qty[l.product_id] || 0} max={l.maximo} onChange={(v) => setQty({ ...qty, [l.product_id]: v })} label={`Cantidad a reingresar ${l.nombre_producto}`} />
                      : <Badge tone="slate">Sin unidades</Badge>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        ))}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Motivo">
            <select className="input" value={reasonId} onChange={(e) => setReasonId(e.target.value)} required>
              <option value="">Seleccionar…</option>
              {reasons.data?.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
            </select>
          </Field>
          <Field label={`Observaciones${reason?.requiere_observacion ? ' (obligatorio para este motivo)' : ''}`}>
            <input className="input" value={obs} onChange={(e) => setObs(e.target.value)} maxLength={500} />
          </Field>
        </div>

        <ErrorBox error={err} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-slate-400">Se descuenta del punto de venta y se suma al depósito en el mismo momento. Queda registrado con su motivo.</p>
          <button className="btn-primary btn-xl" disabled={!items.length || !reasonId || needsObs || busy} onClick={submit}>
            {busy ? <Spinner /> : `Reingresar ${fmtNum(unidades)} unidad${unidades === 1 ? '' : 'es'}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
