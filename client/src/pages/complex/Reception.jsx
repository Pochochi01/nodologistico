import { useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import Icon from '../../components/Icon';
import LocationPicker from '../../components/LocationPicker';
import { Badge, ErrorBox, Field, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDateTime, fmtNum } from '../../utils/format';

const blankLine = () => ({ key: Math.random(), product_id: '', numero_lote: '', fecha_elaboracion: '', fecha_vencimiento: '', cantidad: '', location_id: '', auto: false });
const pad = (n) => String(n).padStart(2, '0');

/**
 * Inbound: recepción de mercadería por remito de proveedor. Usable por admin y operario.
 * Si el producto tiene slot dedicado utilizable (Racks → Slot de picking), la ubicación se completa sola
 * y se muestra como "Ubicación sugerida"; el usuario puede cambiarla. Sin slot: comportamiento habitual.
 */
export default function Reception() {
  const providers = useApi('/providers', { params: { activos: 1 } }); // solo activos: los inactivos no reciben mercadería
  const products = useApi('/products');
  const history = useApi('/inventory/receptions');
  // Una sola carga para todas las líneas (antes: una petición de ubicaciones por línea)
  const locations = useApi('/locations');
  const slots = useApi('/inventory/dedicated-slots');
  const slotOf = useMemo(() => new Map((slots.data || []).map((s) => [s.product_id, s])), [slots.data]);
  const toast = useToast();
  const [providerId, setProviderId] = useState('');
  const [remito, setRemito] = useState('');
  const [lines, setLines] = useState([blankLine()]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const setLine = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  /** Al elegir producto: si tiene slot dedicado utilizable, se asigna; no pisa una ubicación elegida a mano. */
  const chooseProduct = (i, productId) => setLines((ls) => ls.map((l, j) => {
    if (j !== i) return l;
    const d = slotOf.get(Number(productId));
    const canAuto = d?.estado === 'ASIGNADO' && (!l.location_id || l.auto);
    if (canAuto) return { ...l, product_id: productId, location_id: d.slot.id, auto: true };
    return { ...l, product_id: productId, location_id: l.auto ? '' : l.location_id, auto: false };
  }));

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const { data } = await api.post('/inventory/receptions', {
        provider_id: Number(providerId), remito,
        items: lines.map(({ key, auto, ...l }) => ({ ...l, product_id: Number(l.product_id), cantidad: Number(l.cantidad), location_id: Number(l.location_id) })),
      });
      const enSlot = data.asignaciones?.filter((a) => a.resultado === 'SLOT_DEDICADO').length || 0;
      toast(`Remito ${remito} ingresado: ${lines.length} lote(s)${enSlot ? ` · ${enSlot} en slot dedicado` : ''}`);
      setRemito(''); setLines([blankLine()]);
      history.reload(); products.reload(); slots.reload(); locations.reload();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Recepción de mercadería" subtitle="Cada línea genera (o suma a) un lote con vencimiento y ubicación. Los productos con slot dedicado se ubican solos." />
      <form onSubmit={submit} className="card space-y-5 p-5 sm:p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Proveedor">
            <select className="input" required value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              <option value="">Seleccionar…</option>
              {providers.data?.map((p) => <option key={p.id} value={p.id}>{p.razon_social}</option>)}
            </select>
          </Field>
          <Field label="N° de remito"><input className="input num" required value={remito} onChange={(e) => setRemito(e.target.value.toUpperCase())} /></Field>
        </div>

        <div className="space-y-3">
          {lines.map((l, i) => (
            <div key={l.key} className="grid gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-4 sm:grid-cols-12">
              <Field label="Producto" className="sm:col-span-6 lg:col-span-3">
                <select className="input" required value={l.product_id} onChange={(e) => chooseProduct(i, e.target.value)}>
                  <option value="">Seleccionar…</option>
                  {products.data?.map((p) => <option key={p.id} value={p.id}>{p.nombre_producto} ({p.sku})</option>)}
                </select>
              </Field>
              <Field label="Lote" className="sm:col-span-3 lg:col-span-2"><input className="input num" required value={l.numero_lote} onChange={(e) => setLine(i, { numero_lote: e.target.value.toUpperCase() })} /></Field>
              <Field label="Cantidad" className="sm:col-span-3 lg:col-span-1"><input className="input num" type="number" min="1" inputMode="numeric" required value={l.cantidad} onChange={(e) => setLine(i, { cantidad: e.target.value })} /></Field>
              <Field label="Elaboración" className="sm:col-span-4 lg:col-span-2"><input className="input" type="date" value={l.fecha_elaboracion} max={l.fecha_vencimiento || undefined} onChange={(e) => setLine(i, { fecha_elaboracion: e.target.value })} /></Field>
              <Field label="Vencimiento" className="sm:col-span-4 lg:col-span-2"><input className="input" type="date" value={l.fecha_vencimiento} min={l.fecha_elaboracion || undefined} onChange={(e) => setLine(i, { fecha_vencimiento: e.target.value })} /></Field>
              <Field label="Ubicación" className="sm:col-span-4 lg:col-span-2">
                <div className="flex gap-2">
                  <LocationPicker required locations={locations.data} value={l.location_id} onChange={(id) => setLine(i, { location_id: id, auto: false })} />
                  {lines.length > 1 && (
                    <button type="button" className="btn-ghost w-11 shrink-0 p-0" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Quitar línea"><Icon name="x" /></button>
                  )}
                </div>
              </Field>
              {l.product_id && (
                <SlotSuggestion className="sm:col-span-12" dedicated={slotOf.get(Number(l.product_id))} loading={slots.loading && !slots.data}
                  line={l} onUse={(slotId) => setLine(i, { location_id: slotId, auto: true })} />
              )}
            </div>
          ))}
        </div>

        <ErrorBox error={err} />
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
          <button type="button" className="btn-ghost btn-xl" onClick={() => setLines((ls) => [...ls, blankLine()])}><Icon name="plus" />Agregar línea</button>
          <button className="btn-primary btn-xl" disabled={busy}>{busy ? <Spinner /> : 'Registrar recepción'}</button>
        </div>
      </form>

      <h2 className="mb-3 mt-10 font-semibold text-white">Últimas recepciones</h2>
      <div className="table-wrap">
        <table className="tbl">
          <thead><tr><th>Remito</th><th>Proveedor</th><th>Recibió</th><th className="text-right">Lotes</th><th className="text-right">Unid. recibidas</th><th>Fecha</th></tr></thead>
          <tbody>
            {history.data?.map((r) => (
              <tr key={r.id}>
                <td className="num font-medium text-white">{r.remito}</td>
                <td>{r.proveedor}</td>
                <td className="text-slate-400">{r.recibido_por}</td>
                <td className="num text-right">{r.lotes}</td>
                <td className="num text-right">{fmtNum(r.unidades_recibidas)}</td>
                <td className="text-slate-400">{fmtDateTime(r.fecha)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/**
 * "Ubicación sugerida" de la línea según el slot dedicado vigente del producto.
 * ASIGNADO → ✔ Slot dedicado (y se usa salvo que el usuario elija otra) · INACTIVO → ⚠ advertencia, ubicación manual
 * Sin slot o slot eliminado → ⚠ Sin ubicación dedicada (comportamiento habitual).
 */
function SlotSuggestion({ dedicated: d, line, loading, onUse, className = '' }) {
  if (loading) return <p className={`text-xs text-slate-500 ${className}`}>Buscando ubicación dedicada…</p>;
  const usable = d?.estado === 'ASIGNADO';
  const inactive = d?.estado === 'INACTIVO';
  if (!usable && !inactive) {
    return (
      <div className={`flex flex-wrap items-center gap-2 text-xs text-slate-400 ${className}`}>
        <Badge tone="slate">⚠ Sin ubicación dedicada</Badge>
        <span>Elegí la ubicación como siempre.</span>
      </div>
    );
  }
  const s = d.slot;
  const qty = Number(line.cantidad) || 0;
  const usingSlot = Number(line.location_id) === s.id;
  const overCapacity = usable && usingSlot && s.libre !== null && qty > s.libre;
  return (
    <div className={`rounded-xl border px-4 py-3 ${usable ? 'border-emerald-400/25 bg-emerald-400/[0.05]' : 'border-amber-400/30 bg-amber-400/[0.06]'} ${className}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Ubicación sugerida</span>
        {usable
          ? <Badge tone="emerald">✔ Slot dedicado</Badge>
          : <Badge tone="amber">⚠ Slot dedicado {s.activo ? s.estado_operativo.toLowerCase() : 'inactivo'}</Badge>}
        <span className="num text-lg font-semibold text-white">{s.codigo}</span>
        <span className="num text-sm text-slate-300">Pasillo {s.pasillo} · Módulo {pad(s.modulo)} · Nivel {pad(s.nivel)} · Posición {pad(s.posicion)}</span>
        {s.capacidad !== null && <span className="num text-xs text-slate-500">libre {fmtNum(s.libre)} / {fmtNum(s.capacidad)}</span>}
        {d.total > 1 && <span className="text-xs text-slate-500">({d.total} slots para este producto; se usa el vigente)</span>}
      </div>
      {s.descripcion && <p className="mt-1 text-xs text-slate-400">{s.descripcion}</p>}
      {usable && usingSlot && <p className="mt-1 text-xs text-emerald-300">Ubicación dedicada asignada automáticamente.</p>}
      {usable && !usingSlot && (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-amber-200">
          Se usará otra ubicación en lugar del slot dedicado.
          <button type="button" className="rounded-md px-2 py-0.5 text-brand-300 underline hover:text-brand-200" onClick={() => onUse(s.id)}>Usar slot dedicado</button>
        </p>
      )}
      {overCapacity && <p className="mt-1 text-xs text-amber-200">La cantidad supera la capacidad libre del slot ({fmtNum(s.libre)}): elegí otra ubicación para el excedente o dividí la línea.</p>}
      {inactive && <p className="mt-1 text-xs text-amber-200">El slot no está habilitado: elegí otra ubicación (se mantiene el comportamiento habitual).</p>}
    </div>
  );
}
