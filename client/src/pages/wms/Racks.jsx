import { useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDate, fmtNum } from '../../utils/format';

export const LOC_ESTADOS = {
  DISPONIBLE: { label: 'Disponible', tone: 'emerald', cell: 'bg-emerald-400/15 border-emerald-400/30 text-emerald-200' },
  OCUPADA: { label: 'Ocupada', tone: 'brand', cell: 'bg-brand-400/25 border-brand-400/40 text-brand-100' },
  BLOQUEADA: { label: 'Bloqueada', tone: 'rose', cell: 'bg-rose-500/20 border-rose-400/40 text-rose-200' },
  MANTENIMIENTO: { label: 'Mantenimiento', tone: 'amber', cell: 'bg-amber-400/20 border-amber-400/40 text-amber-200' },
};

/**
 * Depósito → Racks. Mapa por pasillo (módulos × niveles, cada celda con sus posiciones) y gestión de ubicaciones.
 * El estado DISPONIBLE/OCUPADA es derivado del stock; BLOQUEADA/MANTENIMIENTO es manual.
 */
export default function Racks() {
  const { can } = useAuth();
  const summary = useApi('/locations/summary');
  const [pasillo, setPasillo] = useState(null);
  const current = pasillo || summary.data?.[0]?.pasillo;
  const { data, loading, error, reload } = useApi('/locations', { params: { pasillo: current }, skip: !current });
  const [generating, setGenerating] = useState(false);
  const [selected, setSelected] = useState(null);
  const editable = can('racks.gestionar');
  const refresh = () => { reload(); summary.reload(); };

  // Agrupa por módulo → nivel (de arriba hacia abajo, como se ve el rack de frente)
  const grid = useMemo(() => {
    const mods = new Map();
    for (const l of data || []) {
      if (!mods.has(l.modulo)) mods.set(l.modulo, new Map());
      const lv = mods.get(l.modulo);
      if (!lv.has(l.nivel)) lv.set(l.nivel, []);
      lv.get(l.nivel).push(l);
    }
    const maxNivel = Math.max(0, ...(data || []).map((l) => l.nivel));
    return { mods: [...mods.entries()].sort((a, b) => a[0] - b[0]), niveles: Array.from({ length: maxNivel }, (_, i) => maxNivel - i) };
  }, [data]);

  return (
    <>
      <PageHeader title="Racks y ubicaciones" subtitle="Código de ubicación: pasillo-módulo-nivel-posición (A-01-03-02)."
        actions={editable && <button className="btn-primary" onClick={() => setGenerating(true)}><Icon name="plus" />Generar ubicaciones</button>} />
      <ErrorBox error={error || summary.error} />

      {summary.loading && !summary.data ? <Loading /> : summary.data?.length === 0 ? (
        <Empty icon="layers" title="Sin ubicaciones">Generá la grilla de tu primer pasillo para empezar a ubicar mercadería.</Empty>
      ) : (
        <>
          <Tabs value={current} onChange={setPasillo}
            tabs={(summary.data || []).map((p) => ({ key: p.pasillo, label: `Pasillo ${p.pasillo}`, count: Number(p.total) }))} />
          {(() => {
            const s = summary.data?.find((p) => p.pasillo === current);
            return s && (
              <div className="mb-4 flex flex-wrap gap-2 text-xs">
                {[['ocupadas', 'OCUPADA'], ['libres', 'DISPONIBLE'], ['bloqueadas', 'BLOQUEADA'], ['mantenimiento', 'MANTENIMIENTO']].map(([k, e]) => (
                  <Badge key={k} tone={LOC_ESTADOS[e].tone}>{LOC_ESTADOS[e].label}: {fmtNum(s[k])}</Badge>
                ))}
              </div>
            );
          })()}

          {loading && !data ? <Loading /> : (
            // Modules wrap onto new rows on narrow screens (aisle map readable on a phone without sideways scroll);
            // the scroll is kept only as a safety net for a single module wider than the screen
            <div className="card overflow-x-auto p-4">
              <div className="flex flex-wrap gap-x-3 gap-y-4">
                {grid.mods.map(([modulo, niveles]) => (
                  <div key={modulo} className="flex flex-col gap-1.5">
                    {grid.niveles.map((n) => (
                      <div key={n} className="flex gap-1">
                        {(niveles.get(n) || []).sort((a, b) => a.posicion - b.posicion).map((l) => (
                          <button key={l.id} onClick={() => setSelected(l.id)} title={`${l.codigo} · ${LOC_ESTADOS[l.estado].label}${l.ocupado ? ` · ${l.ocupado} u.` : ''}`}
                            className={`num grid h-11 w-12 place-items-center rounded-md border text-[10px] transition-transform duration-100 active:scale-95 ${LOC_ESTADOS[l.estado].cell}`}>
                            {String(l.nivel).padStart(2, '0')}-{String(l.posicion).padStart(2, '0')}
                          </button>
                        ))}
                      </div>
                    ))}
                    <p className="num mt-1 text-center text-xs text-slate-500">Mód. {String(modulo).padStart(2, '0')}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {generating && <GenerateModal onClose={() => setGenerating(false)} onDone={(p) => { setGenerating(false); setPasillo(p); refresh(); }} />}
      {selected && <LocationModal id={selected} editable={editable} onClose={() => setSelected(null)} onSaved={() => { setSelected(null); refresh(); }} />}
    </>
  );
}

function GenerateModal({ onClose, onDone }) {
  const [f, setF] = useState({ pasillo: '', m1: 1, m2: 8, n1: 1, n2: 3, p1: 1, p2: 2, capacidad: '', peso_maximo: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const total = Math.max(0, (f.m2 - f.m1 + 1) * (f.n2 - f.n1 + 1) * (f.p2 - f.p1 + 1));
  const set = (k) => (e) => setF({ ...f, [k]: k === 'pasillo' ? e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) : e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const { data } = await api.post('/locations', {
        pasillo: f.pasillo, modulos: [Number(f.m1), Number(f.m2)], niveles: [Number(f.n1), Number(f.n2)], posiciones: [Number(f.p1), Number(f.p2)],
        capacidad: f.capacidad, peso_maximo: f.peso_maximo,
      });
      toast(`${data.creadas} ubicaciones creadas${data.omitidas ? `, ${data.omitidas} ya existían` : ''}`);
      onDone(f.pasillo);
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const Range = ({ label, a, b }) => (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <input className="input num" type="number" min="1" max="99" required value={f[a]} onChange={set(a)} aria-label={`${label} desde`} />
        <span className="text-slate-500">a</span>
        <input className="input num" type="number" min="1" max="99" required value={f[b]} onChange={set(b)} aria-label={`${label} hasta`} />
      </div>
    </Field>
  );
  return (
    <Modal open onClose={onClose} title="Generar ubicaciones">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Pasillo (letras)"><input className="input num" required value={f.pasillo} onChange={set('pasillo')} placeholder="A" /></Field>
        {Range({ label: 'Módulos', a: 'm1', b: 'm2' })}
        {Range({ label: 'Niveles', a: 'n1', b: 'n2' })}
        {Range({ label: 'Posiciones', a: 'p1', b: 'p2' })}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Capacidad (u.)"><input className="input num" type="number" min="0" value={f.capacidad} onChange={set('capacidad')} placeholder="Sin límite" /></Field>
          <Field label="Peso máx. (kg)"><input className="input num" type="number" min="0" step="0.01" value={f.peso_maximo} onChange={set('peso_maximo')} /></Field>
        </div>
        <p className="text-sm text-slate-400">Se crearán hasta <span className="num font-semibold text-white">{fmtNum(total)}</span> ubicaciones{f.pasillo && <> ({f.pasillo}-{String(f.m1).padStart(2, '0')}-{String(f.n1).padStart(2, '0')}-{String(f.p1).padStart(2, '0')} … )</>}. Las existentes se omiten.</p>
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy || !f.pasillo || total < 1 || total > 2000}>{busy ? <Spinner /> : 'Generar'}</button>
      </form>
    </Modal>
  );
}

function LocationModal({ id, editable, onClose, onSaved }) {
  const { data: l, loading, reload } = useApi(`/locations/${id}`);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const products = useApi('/products', { skip: !editable });
  if (l && !f) setF({ descripcion: l.descripcion || '', capacidad: l.capacidad ?? '', peso_maximo: l.peso_maximo ?? '', estado_operativo: l.estado_operativo,
    product_id: l.product_id || '', stock_minimo: l.stock_minimo ?? '', stock_maximo: l.stock_maximo ?? '' });

  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.put(`/locations/${id}`, f); toast('Ubicación actualizada'); onSaved(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm(`¿Dar de baja ${l.codigo}?`)) return;
    try { await api.delete(`/locations/${id}`); toast('Ubicación dada de baja'); onSaved(); } catch (e) { setErr(e); reload(); }
  };

  return (
    <Modal open onClose={onClose} title={l ? `Ubicación ${l.codigo}` : 'Ubicación'}>
      {loading && !l ? <Loading /> : l && f && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={LOC_ESTADOS[l.estado].tone}>{LOC_ESTADOS[l.estado].label}</Badge>
            {l.producto_slot && <Badge tone="violet">Slot: {l.producto_slot}</Badge>}
            <span className="text-slate-400">Pasillo {l.pasillo} · Módulo {l.modulo} · Nivel {l.nivel} · Posición {l.posicion}</span>
          </div>
          {l.contenido.length > 0 ? (
            <ul className="space-y-1.5 text-sm">
              {l.contenido.map((c) => (
                <li key={c.id} className="flex justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2">
                  <span className="min-w-0 truncate text-slate-200">{c.nombre_producto} <span className="num text-xs text-slate-500">Lote {c.numero_lote} · vto {fmtDate(c.fecha_vencimiento)}</span></span>
                  <span className="num shrink-0 font-semibold text-white">{fmtNum(c.cantidad)}{c.cantidad_reservada > 0 && <span className="ml-1 text-xs font-normal text-violet-300">({fmtNum(c.cantidad_reservada)} res.)</span>}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-400">Sin stock.</p>}

          {editable && (
            <form onSubmit={save} className="space-y-4 border-t border-white/[0.06] pt-5">
              <Field label="Estado operativo">
                <select className="input" value={f.estado_operativo} onChange={(e) => setF({ ...f, estado_operativo: e.target.value })}>
                  <option value="HABILITADA">Habilitada</option>
                  <option value="BLOQUEADA">Bloqueada (no participa del picking)</option>
                  <option value="MANTENIMIENTO">Mantenimiento</option>
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Capacidad (u.)"><input className="input num" type="number" min="0" value={f.capacidad} onChange={(e) => setF({ ...f, capacidad: e.target.value })} placeholder="Sin límite" /></Field>
                <Field label="Peso máx. (kg)"><input className="input num" type="number" min="0" step="0.01" value={f.peso_maximo} onChange={(e) => setF({ ...f, peso_maximo: e.target.value })} /></Field>
              </div>
              <Field label="Descripción"><input className="input" value={f.descripcion} onChange={(e) => setF({ ...f, descripcion: e.target.value })} /></Field>
              <fieldset className="space-y-3 rounded-2xl border border-white/[0.07] p-4">
                <legend className="px-2 text-xs font-medium uppercase tracking-wider text-slate-400">Slot de picking (reabastecimiento)</legend>
                <Field label="Producto dedicado">
                  <select className="input" value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value, ...(e.target.value ? {} : { stock_minimo: '', stock_maximo: '' }) })}>
                    <option value="">Ninguno (ubicación de reserva / libre)</option>
                    {products.data?.map((p) => <option key={p.id} value={p.id}>{p.nombre_producto} ({p.sku})</option>)}
                  </select>
                </Field>
                {f.product_id && (
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Mínimo"><input className="input num" type="number" min="0" value={f.stock_minimo} onChange={(e) => setF({ ...f, stock_minimo: e.target.value })} /></Field>
                    <Field label="Máximo"><input className="input num" type="number" min="0" value={f.stock_maximo} onChange={(e) => setF({ ...f, stock_maximo: e.target.value })} /></Field>
                  </div>
                )}
                <p className="text-xs text-slate-500">Si el stock del producto en esta ubicación baja del mínimo, se crea una tarea para reponer hasta el máximo desde otras ubicaciones.</p>
              </fieldset>
              <ErrorBox error={err} />
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
                <button type="button" className="btn-danger" onClick={remove}>Dar de baja</button>
                <button className="btn-primary" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
              </div>
            </form>
          )}
        </div>
      )}
    </Modal>
  );
}
