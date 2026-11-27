import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import { Badge, ErrorBox, Field, Loading, Modal, Spinner, TransferBadge, useToast } from './ui';
import ReturnForm from './ReturnForm';
import OrderCustomerSelector, { customerError, customerToValue, toCustomerPayload } from './OrderCustomerSelector';
import { MOV_TIPOS, TIPO_ORIGEN, TRANSFER_ESTADOS, fmtDate, fmtDateTime, fmtNum } from '../utils/format';

/**
 * Próxima acción según estado/tipo. `field` = columna editable en esa acción; `max`/`def` = límites por línea
 * (espejo de las reglas del servidor, que es quien valida en última instancia).
 */
function nextAction(t) {
  switch (t.estado) {
    case 'BORRADOR': return { key: 'submit', perm: 'transfers.request', label: 'Enviar pedido al depósito' };
    case 'PENDIENTE':
      return t.tipo_origen === 'PEDIDO_PUNTO_VENTA'
        ? { key: 'approve', perm: 'transfers.approve', label: 'Aprobar pedido', field: 'cantidad_aprobada', max: (i) => i.cantidad_solicitada, def: (i) => i.cantidad_solicitada }
        : { key: 'prepare', perm: 'transfers.prepare', label: 'Iniciar preparación', field: 'cantidad_aprobada', max: (i) => i.cantidad_solicitada, def: (i) => i.cantidad_aprobada ?? i.cantidad_solicitada };
    case 'APROBADO': return { key: 'prepare', perm: 'transfers.prepare', label: 'Iniciar preparación', field: 'cantidad_aprobada', max: (i) => i.cantidad_solicitada, def: (i) => i.cantidad_aprobada };
    case 'EN_PREPARACION': return { key: 'dispatch', perm: 'transfers.dispatch', label: 'Despachar', field: 'cantidad_despachada', max: (i) => i.cantidad_aprobada, def: (i) => i.cantidad_aprobada };
    case 'DESPACHADO': return { key: 'receive', perm: 'transfers.receive', label: 'Confirmar recepción', field: 'cantidad_recibida', max: (i) => i.cantidad_despachada, def: (i) => i.cantidad_despachada };
    case 'RECIBIDO':
    case 'PARCIALMENTE_DEVUELTO':
    case 'DEVUELTO': return { key: 'close', perm: 'transfers.close', label: 'Cerrar transferencia' };
    default: return null;
  }
}

const CANCELABLE = ['BORRADOR', 'PENDIENTE', 'APROBADO', 'EN_PREPARACION'];
const COLS = [['cantidad_solicitada', 'Solicitado'], ['cantidad_aprobada', 'Aprobado'], ['cantidad_despachada', 'Despachado'], ['cantidad_recibida', 'Recibido']];
/** States where goods can be returned to the depot (mirror of services/returns.js). */
const RETURNABLE = ['RECIBIDO', 'PARCIALMENTE_DEVUELTO', 'CERRADO'];

/** Movement label by side (PV / depot) and type. */
const movLabel = (m) => (m.tipo === 'DEVOLUCION' || m.tipo === 'REINGRESO'
  ? (m.point_of_sale_id ? 'Salida PV (devolución)' : 'Entrada depósito (devolución)')
  : (m.cantidad > 0 ? 'Entrada PV' : 'Salida depósito'));

export default function TransferDetail({ id, onClose, onChanged }) {
  const { user, can } = useAuth();
  const { data: t, loading, error, reload } = useApi(`/transfers/${id}`);
  const toast = useToast();
  const [qty, setQty] = useState({});
  const [obs, setObs] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [returning, setReturning] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState(false);

  const action = t ? nextAction(t) : null;
  const allowed = action && can(action.perm);
  const editable = allowed && action.field;
  const isPv = user.rol === 'PUNTO_VENTA';
  const canCancel = t && CANCELABLE.includes(t.estado) && can('transfers.cancel') && (!isPv || ['BORRADOR', 'PENDIENTE'].includes(t.estado));
  const canReturn = t && RETURNABLE.includes(t.estado) && can('reingresos.crear')
    && t.items.some((i) => (i.cantidad_recibida || 0) > i.cantidad_devuelta && i.stock_pv > 0);
  const anyReturned = t?.items.some((i) => i.cantidad_devuelta > 0);

  useEffect(() => {
    if (t && action?.field) setQty(Object.fromEntries(t.items.map((i) => [i.product_id, action.def(i) ?? 0])));
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.estado, t?.id]);

  const run = async (key, body) => {
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post(`/transfers/${id}/${key}`, body);
      toast(`${t.numero} → ${TRANSFER_ESTADOS[data.estado].label.toLowerCase()}`);
      setCancelling(false);
      await reload(); onChanged?.();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const submitAction = () => run(action.key, {
    ...(action.field ? { items: t.items.map((i) => ({ product_id: i.product_id, [action.field]: qty[i.product_id] ?? 0 })) } : {}),
    ...(obs ? { observaciones: obs } : {}),
  });

  const diffs = editable ? t.items.filter((i) => (qty[i.product_id] ?? 0) !== action.def(i)).length : 0;
  const shortage = t && ['approve', 'prepare'].includes(action?.key)
    ? t.items.filter((i) => (qty[i.product_id] ?? 0) > i.disponible_deposito) : [];

  return (
    <Modal open onClose={onClose} title={t ? `${t.numero} · ${TIPO_ORIGEN[t.tipo_origen].short}` : 'Transferencia'} wide>
      {loading && !t ? <Loading /> : <ErrorBox error={error} />}
      {t && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <TransferBadge estado={t.estado} />
            <span className="text-slate-300"><span className="text-slate-500">Destino:</span> {t.pos_codigo} · {t.punto_venta}</span>
            {t.tipo_origen === 'PEDIDO_PUNTO_VENTA' && (
              <span className="text-slate-300">
                <span className="text-slate-500">Cliente:</span> {t.cliente ? <>{t.cliente.nombre}{t.cliente.documento ? <span className="num text-xs text-slate-500"> · {t.cliente.documento}</span> : null}{t.cliente.telefono ? <span className="num text-xs text-slate-500"> · {t.cliente.telefono}</span> : null}</> : <span className="text-slate-500">—</span>}
                {['BORRADOR', 'PENDIENTE'].includes(t.estado) && can('transfers.request') && (
                  <button type="button" className="ml-2 text-xs text-brand-300 hover:underline" onClick={() => setEditingCustomer(true)}>{t.cliente ? 'Cambiar' : 'Agregar'}</button>
                )}
              </span>
            )}
            <span className="text-slate-500">Creó {t.creador}</span>
          </div>

          {/* Línea de tiempo de fechas clave */}
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[['Solicitud', t.fecha_solicitud], ['Aprobación', t.fecha_aprobacion], ['Despacho', t.fecha_despacho], ['Recepción', t.fecha_recepcion]].map(([l, d]) => (
              <li key={l} className={`rounded-xl px-3 py-2.5 ${d ? 'bg-brand-400/10' : 'bg-white/[0.03]'}`}>
                <p className="text-[11px] uppercase tracking-wider text-slate-500">{l}</p>
                <p className={`text-sm ${d ? 'text-slate-100' : 'text-slate-600'}`}>{d ? fmtDateTime(d) : '—'}</p>
              </li>
            ))}
          </ol>

          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Producto</th>
                  {COLS.map(([k, l]) => <th key={k} className={`text-right ${editable && action.field === k ? 'text-brand-300' : ''}`}>{l}</th>)}
                  {anyReturned && <th className="text-right">Devuelto</th>}
                  {!isPv && <th className="text-right">Disp. depósito</th>}
                  <th className="text-right">Stock PV</th>
                </tr>
              </thead>
              <tbody>
                {t.items.map((i) => (
                  <tr key={i.id}>
                    <td><span className="font-medium text-white">{i.nombre_producto}</span><span className="num ml-2 text-xs text-slate-500">{i.sku}</span></td>
                    {COLS.map(([k]) => (
                      <td key={k} className="num text-right">
                        {editable && action.field === k ? (
                          <input type="number" inputMode="numeric" min="0" max={action.max(i)} className="input num ml-auto h-10 w-24 text-right"
                            value={qty[i.product_id] ?? ''} aria-label={`${k} ${i.nombre_producto}`}
                            onChange={(e) => setQty({ ...qty, [i.product_id]: Math.max(0, Math.min(action.max(i), Math.floor(Number(e.target.value) || 0))) })} />
                        ) : i[k] === null ? <span className="text-slate-600">—</span> : (
                          <span className={k === 'cantidad_recibida' && i.cantidad_recibida !== i.cantidad_despachada ? 'text-amber-300' : ''}>{fmtNum(i[k])}</span>
                        )}
                      </td>
                    ))}
                    {anyReturned && <td className="num text-right text-violet-300">{fmtNum(i.cantidad_devuelta)}</td>}
                    {!isPv && <td className={`num text-right ${shortage.includes(i) ? 'text-rose-300' : 'text-slate-400'}`}>{fmtNum(i.disponible_deposito)}</td>}
                    <td className="num text-right text-slate-400">{fmtNum(i.stock_pv)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {t.cliente?.observaciones && <p className="rounded-xl bg-white/[0.03] px-4 py-3 text-sm text-slate-300"><span className="text-slate-500">Cliente:</span> {t.cliente.observaciones}</p>}
          {t.observaciones && <p className="rounded-xl bg-white/[0.03] px-4 py-3 text-sm text-slate-300">{t.observaciones}</p>}

          {shortage.length > 0 && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
              Stock de depósito insuficiente para {shortage.map((i) => i.nombre_producto).join(', ')}. Reducí la cantidad para poder prepararlo.
            </p>
          )}

          <ErrorBox error={err} />

          <div className="flex flex-wrap gap-2">
            {!isPv && ['APROBADO', 'EN_PREPARACION'].includes(t.estado) && (
              <a href={`/imprimir/transferencia/${t.id}/preparacion`} target="_blank" rel="noreferrer" className="btn-ghost">Imprimir orden de preparación</a>
            )}
            {canReturn && <button type="button" className="btn-ghost" onClick={() => setReturning(true)}>Reingresar mercadería</button>}
            {['DESPACHADO', 'RECIBIDO', 'PARCIALMENTE_DEVUELTO', 'DEVUELTO', 'CERRADO'].includes(t.estado) && (
              <a href={`/imprimir/transferencia/${t.id}/remito`} target="_blank" rel="noreferrer" className="btn-ghost">Imprimir remito</a>
            )}
          </div>

          {allowed && (
            <div className="space-y-3">
              {action.key === 'receive' && (
                <Field label="Observaciones de recepción (opcional)">
                  <input className="input" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ej.: 2 unidades con envase dañado" />
                </Field>
              )}
              <button className="btn-primary btn-xl w-full" disabled={busy || (action.key === 'prepare' && shortage.length > 0)} onClick={submitAction}>
                {busy ? <Spinner /> : `${action.label}${diffs ? ` (${diffs} línea${diffs > 1 ? 's' : ''} modificada${diffs > 1 ? 's' : ''})` : ''}`}
              </button>
            </div>
          )}

          {canCancel && !cancelling && (
            <button className="btn-danger w-full" onClick={() => setCancelling(true)}>Cancelar transferencia</button>
          )}
          {cancelling && (
            <form className="flex flex-col gap-2 rounded-2xl border border-rose-500/20 p-4 sm:flex-row" onSubmit={(e) => { e.preventDefault(); run('cancel', { motivo }); }}>
              <input className="input" required autoFocus placeholder="Motivo de la cancelación" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
              <button className="btn-danger shrink-0" disabled={busy || !motivo.trim()}>Confirmar cancelación</button>
              <button type="button" className="btn-ghost shrink-0" onClick={() => setCancelling(false)}>Volver</button>
            </form>
          )}

          {t.movimientos.length > 0 && (
            <section>
              <h3 className="mb-2 font-semibold text-white">Movimientos de stock</h3>
              <ul className="space-y-1.5 text-sm">
                {t.movimientos.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/[0.03] px-3 py-2">
                    <Badge tone={MOV_TIPOS[m.tipo]?.tone}>{movLabel(m)}</Badge>
                    <span className="num font-semibold text-white">{m.cantidad > 0 ? '+' : ''}{fmtNum(m.cantidad)}</span>
                    <span className="text-slate-300">{t.items.find((i) => i.product_id === m.product_id)?.nombre_producto}</span>
                    {m.numero_lote && <span className="num text-xs text-slate-500">Lote {m.numero_lote} · {m.ubicacion_rack} · vto {fmtDate(m.fecha_vencimiento)}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {t.reingresos?.length > 0 && (
            <section>
              <h3 className="mb-2 font-semibold text-white">Reingresos al depósito</h3>
              <ul className="space-y-1.5 text-sm">
                {t.reingresos.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/[0.03] px-3 py-2">
                    <span className="num font-medium text-white">{r.numero}</span>
                    <span className="num text-violet-300">{fmtNum(r.unidades)} u.</span>
                    <span className="text-slate-300">{r.motivo}</span>
                    <span className="text-xs text-slate-500">{r.usuario} · {fmtDateTime(r.created_at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="mb-2 font-semibold text-white">Auditoría</h3>
            <ol className="relative space-y-3 border-l border-white/10 pl-5">
              {t.auditoria.map((a) => (
                <li key={a.id} className="relative text-sm">
                  <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-brand-400" />
                  <p className="text-slate-200">
                    <span className="font-medium">{a.accion.charAt(0) + a.accion.slice(1).toLowerCase()}</span>
                    {a.estado_nuevo && <span className="text-slate-500"> · {a.estado_anterior ? `${a.estado_anterior} → ` : ''}{a.estado_nuevo}</span>}
                  </p>
                  <p className="text-xs text-slate-500">{a.usuario || 'sistema'} · {fmtDateTime(a.created_at)}{a.ip ? ` · ${a.ip}` : ''}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
      {editingCustomer && t && (
        <CustomerEditor transfer={t} onClose={() => setEditingCustomer(false)} onSaved={async () => { setEditingCustomer(false); await reload(); onChanged?.(); }} />
      )}
      {returning && t && (
        <ReturnForm initial={{ modalidad: 'REPOSICION', transfer_id: t.id, point_of_sale_id: t.point_of_sale_id }}
          onClose={() => setReturning(false)} onCreated={async () => { setReturning(false); await reload(); onChanged?.(); }} />
      )}
    </Modal>
  );
}

/** Change of the order's customer (registered ⇄ manual ⇄ none) while it is in draft or pending. */
function CustomerEditor({ transfer: t, onClose, onSaved }) {
  const [value, setValue] = useState(() => customerToValue(t.cliente));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const invalid = customerError(value);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.patch(`/transfers/${t.id}/customer`, { cliente: toCustomerPayload(value) });
      toast(`${t.numero}: cliente actualizado`); onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Cliente del pedido ${t.numero}`}>
      <div className="space-y-4">
        <OrderCustomerSelector value={value} onChange={setValue} />
        <ErrorBox error={err} />
        <button type="button" className="btn-primary w-full" disabled={busy || Boolean(invalid)} onClick={save}>{busy ? <Spinner /> : 'Guardar cliente'}</button>
      </div>
    </Modal>
  );
}
