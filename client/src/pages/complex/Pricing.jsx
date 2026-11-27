import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import Icon from '../../components/Icon';
import { Badge, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDate, fmtMoney, today } from '../../utils/format';

const TABS = [['lists', 'Listas de precios'], ['channels', 'Canales'], ['discounts', 'Descuentos por volumen']];

export default function Pricing() {
  const [tab, setTab] = useState('lists');
  return (
    <>
      <PageHeader title="Precios y canales" subtitle="Cada canal toma su lista específica vigente; si no tiene, usa la lista base." />
      <div className="mb-6 flex gap-2 overflow-x-auto" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`min-h-[44px] shrink-0 rounded-xl px-4 text-sm font-medium transition-colors duration-150 ${tab === k ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{l}</button>
        ))}
      </div>
      {tab === 'lists' && <Lists />}
      {tab === 'channels' && <Channels />}
      {tab === 'discounts' && <Discounts />}
    </>
  );
}

function Lists() {
  const { data, loading, error, reload } = useApi('/price-lists');
  const channels = useApi('/channels');
  const [editing, setEditing] = useState(null);
  const [matrix, setMatrix] = useState(null);
  const chName = (id) => channels.data?.find((c) => c.id === id)?.nombre;
  if (loading && !data) return <Loading />;
  return (
    <>
      <ErrorBox error={error} />
      <div className="mb-4 flex justify-end"><button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nueva lista</button></div>
      <div className="grid gap-4 md:grid-cols-2">
        {data?.map((l) => (
          <article key={l.id} className="card p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-semibold text-white">{l.nombre}</h3>
                <p className="mt-0.5 text-xs text-slate-400">{fmtDate(l.fecha_vigencia_inicio)} → {l.fecha_vigencia_fin ? fmtDate(l.fecha_vigencia_fin) : 'sin fin'}</p>
              </div>
              <div className="flex gap-1.5">
                {Boolean(l.es_base) && <Badge tone="violet">Base</Badge>}
                <Badge tone={l.vigente ? 'emerald' : 'slate'}>{l.vigente ? 'Vigente' : 'No vigente'}</Badge>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {(l.canales || []).map((c) => <Badge key={c}>{chName(c)}</Badge>)}
              {!(l.canales || []).length && <span className="text-xs text-slate-500">Sin canales asignados</span>}
            </div>
            <div className="mt-5 flex gap-2">
              <button className="btn-primary flex-1" onClick={() => setMatrix(l)}>Precios ({l.productos})</button>
              <button className="btn-ghost" onClick={() => setEditing(l)}>Editar</button>
            </div>
          </article>
        ))}
      </div>
      {editing && <ListForm list={editing} channels={channels.data || []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {matrix && <PriceMatrix list={matrix} onClose={() => { setMatrix(null); reload(); }} />}
    </>
  );
}

function ListForm({ list, channels, onClose, onSaved }) {
  const isNew = !list.id;
  const [f, setF] = useState({ nombre: '', es_base: 0, fecha_vigencia_inicio: today(), fecha_vigencia_fin: '', canales: [], ...list });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const toggleCh = (id) => setF({ ...f, canales: f.canales?.includes(id) ? f.canales.filter((c) => c !== id) : [...(f.canales || []), id] });
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    const body = { ...f, canales: f.canales || [] };
    try {
      if (isNew) await api.post('/price-lists', body); else await api.put(`/price-lists/${f.id}`, body);
      toast('Lista guardada'); onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Nueva lista de precios' : 'Editar lista'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nombre"><input className="input" required value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Vigencia desde"><input className="input" type="date" required value={f.fecha_vigencia_inicio} onChange={(e) => setF({ ...f, fecha_vigencia_inicio: e.target.value })} /></Field>
          <Field label="Hasta (opcional)"><input className="input" type="date" value={f.fecha_vigencia_fin || ''} onChange={(e) => setF({ ...f, fecha_vigencia_fin: e.target.value })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={Boolean(f.es_base)} onChange={(e) => setF({ ...f, es_base: Number(e.target.checked) })} />Lista base (respaldo para canales sin lista propia)</label>
        <div>
          <p className="label">Canales que usan esta lista</p>
          <div className="flex flex-wrap gap-2">
            {channels.map((c) => (
              <button type="button" key={c.id} onClick={() => toggleCh(c.id)} aria-pressed={f.canales?.includes(c.id)}
                className={`min-h-[40px] rounded-xl px-3 text-sm transition-colors duration-150 ${f.canales?.includes(c.id) ? 'bg-brand-400 text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{c.nombre}</button>
            ))}
          </div>
        </div>
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
      </form>
    </Modal>
  );
}

function PriceMatrix({ list, onClose }) {
  const { data, loading, reload } = useApi(`/price-lists/${list.id}/prices`);
  const [rows, setRows] = useState([]);
  const [margin, setMargin] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (data) setRows(data.map((r) => ({ ...r, nuevo: r.precio ?? '' }))); }, [data]);

  const save = async (body) => {
    setBusy(true);
    try {
      const { data: r } = await api.put(`/price-lists/${list.id}/prices`, body);
      toast(`${r.actualizados} precios actualizados`); reload();
    } catch (e) { toast(e.message, 'rose'); } finally { setBusy(false); }
  };
  const changed = rows.filter((r) => String(r.nuevo) !== String(r.precio ?? '') && r.nuevo !== '');

  return (
    <Modal open onClose={onClose} title={`Precios · ${list.nombre}`} wide>
      <div className="mb-4 flex flex-col gap-2 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-4 sm:flex-row sm:items-end">
        <Field label="Recalcular todo con margen sobre costo (%)" className="flex-1">
          <input className="input num" type="number" step="0.1" value={margin} onChange={(e) => setMargin(e.target.value)} placeholder="Ej: 30" />
        </Field>
        <button className="btn-ghost" disabled={margin === '' || busy} onClick={() => save({ margen_global: Number(margin) })}>Aplicar margen</button>
      </div>
      {loading && !data ? <Loading /> : (
        <div className="table-wrap max-h-[50vh]">
          <table className="tbl">
            <thead><tr><th>Producto</th><th className="text-right">Costo</th><th className="text-right">Margen</th><th className="w-40 text-right">Precio</th></tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const m = r.nuevo !== '' && r.costo_base > 0 ? ((Number(r.nuevo) / r.costo_base - 1) * 100).toFixed(1) : null;
                return (
                  <tr key={r.product_id}>
                    <td><span className="text-white">{r.nombre_producto}</span><span className="num ml-2 text-xs text-slate-500">{r.sku}</span></td>
                    <td className="num text-right text-slate-400">{fmtMoney(r.costo_base)}</td>
                    <td className={`num text-right ${m !== null && m < 0 ? 'text-rose-300' : 'text-slate-300'}`}>{m !== null ? `${m}%` : '—'}</td>
                    <td className="text-right">
                      <input className="input num h-10 text-right" type="number" step="0.01" min="0" value={r.nuevo}
                        onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, nuevo: e.target.value } : x)))} aria-label={`Precio ${r.nombre_producto}`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <button className="btn-primary mt-4 w-full" disabled={!changed.length || busy}
        onClick={() => save({ items: changed.map((r) => ({ product_id: r.product_id, precio: Number(r.nuevo) })) })}>
        {busy ? <Spinner /> : `Guardar ${changed.length || ''} cambios`}
      </button>
    </Modal>
  );
}

function Channels() {
  const { data, loading, reload } = useApi('/channels');
  const toast = useToast();
  const rename = async (c) => {
    const nombre = window.prompt('Nuevo nombre del canal', c.nombre);
    if (!nombre || nombre === c.nombre) return;
    try { await api.put(`/channels/${c.id}`, { nombre }); reload(); } catch (e) { toast(e.message, 'rose'); }
  };
  if (loading && !data) return <Loading />;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {data?.map((c) => (
        <article key={c.id} className="card p-5">
          <Badge tone="brand">{c.codigo}</Badge>
          <h3 className="mt-3 font-semibold text-white">{c.nombre}</h3>
          <p className="mt-1 text-sm text-slate-400">{c.listas || 'Usa lista base'}</p>
          <p className="mt-1 text-xs text-slate-500">{c.clientes} clientes</p>
          <button className="btn-ghost mt-4 min-h-[36px] text-xs" onClick={() => rename(c)}>Renombrar</button>
        </article>
      ))}
    </div>
  );
}

function Discounts() {
  const { data, loading, reload } = useApi('/volume-discounts');
  const channels = useApi('/channels');
  const products = useApi('/products');
  const toast = useToast();
  const [f, setF] = useState({ sales_channel_id: '', product_id: '', cantidad_minima: '', tipo_descuento: 'PORCENTAJE', valor_descuento: '' });
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const add = async (e) => {
    e.preventDefault();
    try { await api.post('/volume-discounts', f); toast('Descuento creado'); setErr(null); reload(); } catch (e2) { setErr(e2); }
  };
  const remove = async (id) => { try { await api.delete(`/volume-discounts/${id}`); reload(); } catch (e) { toast(e.message, 'rose'); } };

  return (
    <>
      <form onSubmit={add} className="card mb-6 grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
        <Field label="Canal" className="lg:col-span-1">
          <select className="input" required value={f.sales_channel_id} onChange={set('sales_channel_id')}>
            <option value="">—</option>{channels.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        </Field>
        <Field label="Producto" className="lg:col-span-2">
          <select className="input" required value={f.product_id} onChange={set('product_id')}>
            <option value="">—</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.nombre_producto}</option>)}
          </select>
        </Field>
        <Field label="Desde (u.)"><input className="input num" type="number" min="1" required value={f.cantidad_minima} onChange={set('cantidad_minima')} /></Field>
        <Field label="Descuento">
          <div className="flex gap-2">
            <select className="input w-20 px-2" value={f.tipo_descuento} onChange={set('tipo_descuento')} aria-label="Tipo"><option value="PORCENTAJE">%</option><option value="MONTO_FIJO">$</option></select>
            <input className="input num" type="number" step="0.01" min="0" required value={f.valor_descuento} onChange={set('valor_descuento')} aria-label="Valor" />
          </div>
        </Field>
        <button className="btn-primary"><Icon name="plus" />Agregar</button>
        {err && <div className="sm:col-span-2 lg:col-span-6"><ErrorBox error={err} /></div>}
      </form>
      {loading && !data ? <Loading /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Canal</th><th>Producto</th><th className="text-right">Desde</th><th className="text-right">Descuento</th><th /></tr></thead>
            <tbody>
              {data?.map((d) => (
                <tr key={d.id}>
                  <td>{d.canal_nombre}</td>
                  <td className="text-white">{d.nombre_producto}</td>
                  <td className="num text-right">{d.cantidad_minima} u.</td>
                  <td className="num text-right text-brand-300">{d.tipo_descuento === 'PORCENTAJE' ? `-${Number(d.valor_descuento)}%` : `-${fmtMoney(d.valor_descuento)}`}</td>
                  <td className="text-right"><button className="btn-danger min-h-[36px] px-3 text-xs" onClick={() => remove(d.id)}>Quitar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
