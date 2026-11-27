import { memo, useMemo, useRef, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDate, fmtMoney, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';
import { optimizeImage } from '../../utils/imageOptimize';

const IVAS = [0, 2.5, 5, 10.5, 21, 27];
const PAGE = 200;

export default function Products() {
  const { data, loading, error, reload } = useApi('/products');
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const rows = useMemo(() => smartFilter(data, search, (p) => [p.nombre_producto, p.sku, p.marca]), [data, search]);
  return (
    <>
      <PageHeader title="Productos" subtitle="Catálogo maestro del complejo: datos, imágenes, costo, IVA, utilidad y precio de venta."
        actions={<button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo producto</button>} />
      <label className="relative mb-4 block">
        <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input className="input pl-10" placeholder="Buscar por nombre, código o marca" value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} aria-label="Buscar producto" />
      </label>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : rows.length === 0 ? <Empty icon="box" title="Sin productos" /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th className="w-14" /><th>SKU</th><th>Producto</th><th>UM</th><th className="text-right">Costo</th><th className="text-right">Precio venta</th><th className="text-right">Stock</th><th>Próx. vto.</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {rows.slice(0, limit).map((p) => (
                <tr key={p.id}>
                  <td>{p.imagen ? <img src={p.imagen} alt="" loading="lazy" decoding="async" className="h-10 w-10 rounded-lg bg-white object-contain" /> : <span className="grid h-10 w-10 place-items-center rounded-lg bg-white/[0.04] text-slate-600"><Icon name="box" className="h-4 w-4" /></span>}</td>
                  <td className="num text-slate-400">{p.sku}</td>
                  <td className="font-medium text-white">{p.nombre_producto}{p.marca && <span className="block text-xs font-normal text-slate-500">{p.marca}</span>}</td>
                  <td>{p.unidad_medida}</td>
                  <td className="num text-right">{fmtMoney(p.costo_base)}</td>
                  <td className="num text-right text-white">{p.precio_venta != null ? fmtMoney(p.precio_venta) : <span className="text-slate-600">—</span>}</td>
                  <td className={`num text-right ${Number(p.stock_total) === 0 ? 'text-rose-300' : ''}`}>{fmtNum(p.stock_total)}</td>
                  <td>{fmtDate(p.proximo_vencimiento)}</td>
                  <td><Badge tone={p.activo ? 'emerald' : 'slate'}>{p.activo ? 'Activo' : 'Inactivo'}</Badge></td>
                  <td className="text-right"><button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setEditing(p)}>Editar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > limit && <button type="button" className="btn-ghost mt-3 w-full" onClick={() => setLimit((l) => l + PAGE)}>Mostrar más ({fmtNum(rows.length - limit)} restantes)</button>}
      {editing && <ProductEditor productId={editing.id} onClose={() => setEditing(null)} onSaved={reload} />}
    </>
  );
}

/** Suggested price = cost × (1 + margin) × (1 + VAT). Informational only: it never overwrites the price. */
const suggested = (costo, utilidad, iva) => {
  const c = Number(costo); const u = Number(utilidad) || 0; const i = Number(iva) || 0;
  return c > 0 ? Math.round(c * (1 + u / 100) * (1 + i / 100) * 100) / 100 : null;
};

/**
 * Advanced edit (and create) modal: Data · Prices · Images.
 * New product: it is saved first; then the images section is enabled.
 */
function ProductEditor({ productId, onClose, onSaved }) {
  const [id, setId] = useState(productId || null);
  const detail = useApi(id ? `/products/${id}` : null, { skip: !id });
  const [tab, setTab] = useState('datos');
  const loaded = !id || detail.data;
  return (
    <Modal open onClose={onClose} title={id ? `Editar producto${detail.data ? ` · ${detail.data.sku}` : ''}` : 'Nuevo producto'} wide>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'datos', label: 'Datos y precios' }, { key: 'imagenes', label: `Imágenes${detail.data ? ` (${detail.data.imagenes.length})` : ''}` }]} />
      <div className="mt-4">
        {!loaded ? <Loading /> : tab === 'datos' ? (
          <ProductDataForm key={id || 'nuevo'} product={detail.data} categorias={detail.data?.categorias}
            onSaved={async (newId) => { onSaved(); if (!id) { setId(newId); setTab('imagenes'); } else { await detail.reload(); } }} />
        ) : id ? (
          <ImagesEditor product={detail.data} onChanged={async () => { await detail.reload(); onSaved(); }} />
        ) : <Empty icon="box" title="Guarde el producto primero">Las imágenes se cargan una vez creado el producto.</Empty>}
      </div>
    </Modal>
  );
}

function ProductDataForm({ product, categorias, onSaved }) {
  const isNew = !product;
  const [f, setF] = useState(() => ({
    sku: '', nombre_producto: '', costo_base: '', unidad_medida: 'UN', activo: 1, alicuota_iva: 21, utilidad: 0,
    marca: '', descripcion: '', observaciones: '', category_id: '', ...(product || {}),
    precio_venta: product?.precio_venta ?? '',
  }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? Number(e.target.checked) : e.target.value });
  const sug = suggested(f.costo_base, f.utilidad, f.alicuota_iva);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const body = { ...f, category_id: f.category_id || null, precio_venta: f.precio_venta === '' ? undefined : f.precio_venta };
      delete body.imagenes; delete body.categorias; delete body.lista_precios; delete body.limites;
      let newId = product?.id;
      if (isNew) newId = (await api.post('/products', body)).data.id; else await api.put(`/products/${product.id}`, body);
      toast(isNew ? 'Producto creado: ahora puede cargar sus imágenes' : 'Producto actualizado'); onSaved(newId);
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-5">
      <section className="grid gap-4 sm:grid-cols-2">
        <Field label="SKU"><input className="input num" required value={f.sku} onChange={set('sku')} /></Field>
        <Field label="Unidad de medida">
          <select className="input" value={f.unidad_medida} onChange={set('unidad_medida')}>
            {['UN', 'PACK', 'CAJA', 'KG', 'LT', 'BULTO'].map((u) => <option key={u}>{u}</option>)}
          </select>
        </Field>
        <Field label="Nombre" className="sm:col-span-2"><input className="input" required value={f.nombre_producto} onChange={set('nombre_producto')} /></Field>
        <Field label="Marca"><input className="input" value={f.marca || ''} onChange={set('marca')} maxLength={80} /></Field>
        <Field label="Categoría">
          <select className="input" value={f.category_id || ''} onChange={set('category_id')}>
            <option value="">Sin categoría</option>
            {categorias?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        </Field>
        <Field label="Descripción" className="sm:col-span-2"><textarea className="input min-h-[70px]" value={f.descripcion || ''} onChange={set('descripcion')} maxLength={500} /></Field>
        <Field label="Observaciones" className="sm:col-span-2"><input className="input" value={f.observaciones || ''} onChange={set('observaciones')} maxLength={500} /></Field>
      </section>

      <section className="rounded-2xl border border-white/[0.07] p-4">
        <h3 className="mb-3 font-semibold text-white">Precios</h3>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Field label="Precio de costo"><input className="input num" type="number" step="0.01" min="0" required value={f.costo_base} onChange={set('costo_base')} /></Field>
          <Field label="IVA %">
            <select className="input num" value={Number(f.alicuota_iva)} onChange={set('alicuota_iva')}>{IVAS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
          </Field>
          <Field label="Utilidad %"><input className="input num" type="number" step="0.01" min="0" max="1000" value={f.utilidad} onChange={set('utilidad')} /></Field>
          <Field label="Precio de venta (final)"><input className="input num" type="number" step="0.01" min="0" value={f.precio_venta} onChange={set('precio_venta')} placeholder="Sin precio" /></Field>
        </div>
        <div className="mt-3 flex flex-col gap-2 rounded-xl bg-white/[0.03] px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span className="text-slate-400">
            Precio sugerido: <span className="num font-semibold text-white">{sug ? fmtMoney(sug) : '—'}</span>
            <span className="block text-xs text-slate-500">Costo × (1 + utilidad) × (1 + IVA). Es informativo: no cambia el precio de venta.</span>
          </span>
          {sug && Number(f.precio_venta) !== sug && <button type="button" className="btn-ghost h-9 shrink-0 px-3 text-xs" onClick={() => setF({ ...f, precio_venta: sug })}>Usar sugerido</button>}
        </div>
        {product?.lista_precios && <p className="mt-2 text-xs text-slate-500">El precio de venta se guarda en la lista vigente «{product.lista_precios.nombre}» (la que usa el canal minorista y el POS).</p>}
      </section>

      {!isNew && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={Boolean(f.activo)} onChange={set('activo')} />Activo (visible en catálogo)</label>}
      <ErrorBox error={err} />
      <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
    </form>
  );
}

/**
 * Images: 1 main + up to (max − 1) secondaries. Upload with instant preview (local URL) and prior optimization
 * in the browser; the server validates and re-processes. Replace, delete, reorder and mark as main.
 */
function ImagesEditor({ product, onChanged }) {
  const max = product.limites?.max_imagenes || 4;
  const principal = product.imagenes.find((i) => i.es_principal) || null;
  const secundarias = product.imagenes.filter((i) => !i.es_principal);
  const [pending, setPending] = useState({}); // slotKey → local preview URL while uploading
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const run = async (fn, msg) => {
    setBusy(true); setErr(null);
    try { await fn(); if (msg) toast(msg); await onChanged(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const upload = (slotKey, file, fields) => run(async () => {
    const preview = URL.createObjectURL(file);
    setPending((p) => ({ ...p, [slotKey]: preview }));
    try {
      const optimized = await optimizeImage(file);
      const fd = new FormData();
      fd.append('imagen', optimized);
      Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
      await api.post(`/products/${product.id}/images`, fd, { timeout: 60000 });
    } finally {
      setPending((p) => { const n = { ...p }; delete n[slotKey]; return n; });
      URL.revokeObjectURL(preview);
    }
  }, 'Imagen guardada');
  const remove = (img) => window.confirm('¿Eliminar esta imagen? Se borra definitivamente.') && run(() => api.delete(`/products/${product.id}/images/${img.id}`), 'Imagen eliminada');
  const move = (idx, dir) => {
    const ids = secundarias.map((s) => s.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    run(() => api.put(`/products/${product.id}/images/order`, { ids }));
  };
  const makeMain = (img) => run(() => api.patch(`/products/${product.id}/images/${img.id}/principal`), 'Imagen principal actualizada');

  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 font-semibold text-white">Imagen principal</h3>
        <ImageSlot img={principal} preview={pending.principal} busy={busy} large
          onFile={(file) => upload('principal', file, { slot: 'principal' })}
          onRemove={principal ? () => remove(principal) : undefined} />
      </section>
      <section>
        <h3 className="mb-2 font-semibold text-white">Imágenes adicionales <span className="text-xs font-normal text-slate-500">({secundarias.length}/{max - 1})</span></h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {Array.from({ length: max - 1 }, (_, k) => {
            const img = secundarias[k];
            const key = img ? `s${img.id}` : `nuevo${k}`;
            return (
              <ImageSlot key={key} img={img} preview={pending[key]} busy={busy}
                onFile={(file) => upload(key, file, img ? { replace_id: img.id } : { slot: 'secundaria' })}
                onRemove={img ? () => remove(img) : undefined}
                actions={img && (
                  <>
                    <button type="button" className="rounded-lg bg-black/50 p-1.5 text-white disabled:opacity-30" disabled={busy || k === 0} onClick={() => move(k, -1)} aria-label="Mover a la izquierda"><Icon name="back" className="h-3.5 w-3.5" /></button>
                    <button type="button" className="rounded-lg bg-black/50 p-1.5 text-white disabled:opacity-30" disabled={busy || k === secundarias.length - 1} onClick={() => move(k, 1)} aria-label="Mover a la derecha"><Icon name="arrow" className="h-3.5 w-3.5" /></button>
                    <button type="button" className="rounded-lg bg-black/50 px-2 py-1 text-[11px] text-white" disabled={busy} onClick={() => makeMain(img)}>Principal</button>
                  </>
                )} />
            );
          })}
        </div>
      </section>
      <p className="text-xs text-slate-500">JPG, PNG o WEBP. Se optimizan antes de subir y el servidor las re-procesa (máx. 1400 px, WEBP, sin metadatos).</p>
      <ErrorBox error={err} />
    </div>
  );
}

/** Image slot: preview, upload/replace (file input) and delete. Memoized: it does not re-render when other slots change. */
const ImageSlot = memo(function ImageSlot({ img, preview, busy, large, onFile, onRemove, actions }) {
  const input = useRef(null);
  const src = preview || img?.url;
  return (
    <div className={`group relative overflow-hidden rounded-2xl border border-dashed border-white/15 bg-white/[0.02] ${large ? 'aspect-[4/3] max-w-md' : 'aspect-square'}`}>
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" className={`h-full w-full bg-white object-contain ${preview ? 'opacity-60' : ''}`} />
      ) : (
        <button type="button" className="grid h-full w-full place-items-center text-slate-500 hover:text-white" disabled={busy} onClick={() => input.current?.click()} aria-label="Agregar imagen">
          <span className="flex flex-col items-center gap-1 text-sm"><Icon name="plus" className="h-6 w-6" />{large ? 'Subir imagen' : 'Agregar'}</span>
        </button>
      )}
      {preview && <span className="absolute inset-0 grid place-items-center"><Spinner /></span>}
      {img && !preview && (
        <div className="absolute inset-x-1.5 bottom-1.5 flex flex-wrap items-center justify-end gap-1">
          {actions}
          <button type="button" className="rounded-lg bg-black/50 px-2 py-1 text-[11px] text-white" disabled={busy} onClick={() => input.current?.click()}>Reemplazar</button>
          {onRemove && <button type="button" className="rounded-lg bg-rose-600/80 p-1.5 text-white" disabled={busy} onClick={onRemove} aria-label="Eliminar imagen"><Icon name="x" className="h-3.5 w-3.5" /></button>}
        </div>
      )}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onFile(file); }} />
    </div>
  );
});
