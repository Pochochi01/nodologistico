import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import LocationPicker from '../../components/LocationPicker';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDate, fmtNum } from '../../utils/format';

function expiryTone(d) {
  if (d === null || d === undefined) return 'slate';
  if (d < 0) return 'rose';
  if (d <= 15) return 'amber';
  return 'emerald';
}

/** Stock por lote × ubicación, ordenado como sale (FEFO), con ajuste por conteo y reubicación. */
export default function Stock() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const vencidos = params.get('vencidos') === '1';
  const search = useSmartSearch();
  const { data, loading, error, reload } = useApi('/inventory/stock', { params: { q: search.query || undefined, vencidos: vencidos ? 1 : undefined } });
  const policy = useApi('/settings/logistics');
  const [action, setAction] = useState(null); // { type: 'adjust'|'relocate', row }
  const editable = can('inventario.gestionar');

  return (
    <>
      <PageHeader title="Stock por ubicación"
        subtitle={policy.data ? `Política activa: ${policy.data.inventory_rotation_method}. ${policy.data.bloquear_productos_vencidos ? 'Vencidos bloqueados.' : 'Vencidos habilitados para salida.'}` : 'Lote × ubicación'} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <label className="relative flex-1">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-10" placeholder="Producto, SKU, lote o ubicación" value={search.text} onChange={search.onChange} aria-label="Buscar" />
        </label>
        <label className="btn-ghost cursor-pointer">
          <input type="checkbox" className="accent-rose-400" checked={vencidos} onChange={(e) => setParams(e.target.checked ? { vencidos: '1' } : {})} /> Solo vencidos
        </label>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="layers" title="Sin stock para el filtro">Registrá una recepción para ingresar mercadería.</Empty> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Producto</th><th>Lote</th><th>Ubicación</th><th>Vencimiento</th><th>Ingreso</th><th className="text-right">Cantidad</th>{editable && <th />}</tr></thead>
            <tbody>
              {data?.map((r) => (
                <tr key={r.id}>
                  <td><span className="font-medium text-white">{r.nombre_producto}</span><span className="num ml-2 text-xs text-slate-500">{r.sku}</span></td>
                  <td className="num">{r.numero_lote}</td>
                  <td>
                    <span className="num text-brand-300">{r.ubicacion}</span>
                    {r.estado_operativo !== 'HABILITADA' && <Badge tone="rose" className="ml-2">{r.estado_operativo.toLowerCase()}</Badge>}
                  </td>
                  <td>{r.fecha_vencimiento
                    ? <Badge tone={expiryTone(r.dias_para_vencer)}>{fmtDate(r.fecha_vencimiento)}{r.vencido ? ' · vencido' : ''}</Badge>
                    : <span className="text-slate-500">No perecedero</span>}</td>
                  <td className="text-slate-400">{fmtDate(r.fecha_ingreso)}</td>
                  <td className="num text-right text-base font-semibold text-white">
                    {fmtNum(r.cantidad)} <span className="text-xs font-normal text-slate-500">{r.unidad_medida}</span>
                    {r.cantidad_reservada > 0 && <span className="block text-xs font-normal text-violet-300">{fmtNum(r.cantidad_reservada)} reservadas</span>}
                  </td>
                  {editable && (
                    <td className="space-x-2 whitespace-nowrap text-right">
                      <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setAction({ type: 'relocate', row: r })}>Reubicar</button>
                      <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setAction({ type: 'adjust', row: r })}>Ajustar</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {action && <StockActionModal {...action} onClose={() => setAction(null)} onSaved={() => { setAction(null); reload(); }} />}
    </>
  );
}

function StockActionModal({ type, row, onClose, onSaved }) {
  const isAdjust = type === 'adjust';
  const [cantidad, setCantidad] = useState(isAdjust ? row.cantidad : row.cantidad);
  const [to, setTo] = useState('');
  const [motivo, setMotivo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (isAdjust) await api.patch(`/inventory/stock/${row.id}`, { cantidad: Number(cantidad), motivo });
      else await api.post(`/inventory/stock/${row.id}/relocate`, { to_location_id: Number(to), cantidad: Number(cantidad), motivo });
      toast(isAdjust ? 'Ajuste registrado' : 'Stock reubicado'); onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`${isAdjust ? 'Ajustar' : 'Reubicar'} · ${row.ubicacion}`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-400">{row.nombre_producto} · lote <span className="num">{row.numero_lote}</span> · {fmtNum(row.cantidad)} u. en esta ubicación</p>
        {!isAdjust && <Field label="Ubicación destino"><LocationPicker required exclude={row.location_id} value={to} onChange={(id) => setTo(id)} /></Field>}
        <Field label={isAdjust ? 'Cantidad contada' : 'Cantidad a mover'}>
          <input className="input num" type="number" min={isAdjust ? 0 : 1} max={isAdjust ? undefined : row.cantidad} inputMode="numeric" required value={cantidad} onChange={(e) => setCantidad(e.target.value)} />
        </Field>
        <Field label={isAdjust ? 'Motivo (obligatorio)' : 'Motivo (opcional)'}>
          <input className="input" required={isAdjust} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder={isAdjust ? 'Conteo cíclico, rotura, faltante…' : ''} />
        </Field>
        {isAdjust && Number(cantidad) !== row.cantidad && (
          <p className={`text-sm ${Number(cantidad) < row.cantidad ? 'text-rose-300' : 'text-emerald-300'}`}>Diferencia: {Number(cantidad) - row.cantidad > 0 ? '+' : ''}{fmtNum(Number(cantidad) - row.cantidad)} u.</p>
        )}
        <ErrorBox error={err} />
        <button className="btn-primary btn-xl w-full" disabled={busy || (!isAdjust && !to)}>{busy ? <Spinner /> : isAdjust ? 'Registrar ajuste' : 'Reubicar'}</button>
      </form>
    </Modal>
  );
}
