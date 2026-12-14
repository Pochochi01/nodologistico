import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDate, fmtMoney, fmtNum } from '../../utils/format';
import { optimizeImage } from '../../utils/imageOptimize';
import SafeImage from '../../components/SafeImage';
import DeleteProductModal from '../../components/DeleteProductModal';
import { useAuth } from '../../context/AuthContext';
import SearchSelect from '../../components/SearchSelect';
import { CategoryQuickModal, LocationQuickModal, ProviderQuickModal } from '../../components/QuickCreateModals';

const IVAS = [0, 2.5, 5, 10.5, 21, 27];
const PAGE_SIZE = 50;
const NO_RESULTS = 'No se encontraron productos con los filtros seleccionados.';
const URL_KEYS = { q: 'q', articulo: 'product_id', proveedor: 'provider_id', categoria: 'category_id', estado: 'estado', stock: 'stock' };

/**
 * Productos — product master with DEPENDENT filters resolved on the server (services/productSearch.js):
 *   Artículo (text + suggestions) · Proveedor · Categoría · Estado, combinable in any order.
 *   Each selector only offers the options compatible with the OTHER filters, with their product count
 *   (GET /products/filters); the grid (GET /products/search) and the suggestions (GET /products/suggest) use the
 *   same conditions, so the three always agree.
 * Filters and page live in the URL (?q=&articulo=&proveedor=&categoria=&estado=&pagina=): editing a product (modal),
 * saving, reloading or going back keeps the same list.
 */
export default function Products() {
  const [sp, setSp] = useSearchParams();
  const search = useSmartSearch({ initial: sp.get('q') || '' });
  const f = {
    articulo: sp.get('articulo') || '', proveedor: sp.get('proveedor') || '', categoria: sp.get('categoria') || '',
    estado: sp.get('estado') || '', stock: sp.get('stock') || '', pagina: Math.max(1, Number(sp.get('pagina')) || 1),
  };
  // Shared filter params (API names) — the text is the debounced query (useSmartSearch.query)
  const filterParams = useMemo(() => Object.fromEntries(Object.entries({ q: search.query, articulo: f.articulo, proveedor: f.proveedor, categoria: f.categoria, estado: f.estado, stock: f.stock })
    .filter(([, v]) => v).map(([k, v]) => [URL_KEYS[k], v])), [search.query, f.articulo, f.proveedor, f.categoria, f.estado, f.stock]);
  const { data, loading, error, reload } = useApi('/products/search', { params: { ...filterParams, page: f.pagina, limit: PAGE_SIZE } });
  const opts = useApi('/products/filters', { params: filterParams });
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const { can } = useAuth();
  const canDelete = can('productos.eliminar');
  const delBtn = (p, cls) => canDelete && (
    <button type="button" className={`btn-ghost text-rose-300 hover:bg-rose-500/10 hover:text-rose-200 ${cls}`} onClick={() => setDeleting(p)}
      aria-label={`Eliminar ${p.nombre_producto}`} title="Eliminar"><Icon name="trash" className="h-4 w-4" /></button>
  );

  /** Updates URL params; any filter change goes back to page 1 (pagination is kept otherwise). */
  const update = (changes) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(changes)) { if (v === '' || v === null || v === undefined || (k === 'pagina' && v === 1)) next.delete(k); else next.set(k, String(v)); }
    if (!('pagina' in changes)) next.delete('pagina');
    setSp(next, { replace: true });
  };
  useEffect(() => {
    if ((sp.get('q') || '') !== search.query) update({ q: search.query });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.query]);
  useEffect(() => { if (data && data.page !== f.pagina) update({ pagina: data.page }); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = Boolean(search.text || f.articulo || f.proveedor || f.categoria || f.estado || f.stock);
  const clear = () => { search.clear(); setSp(new URLSearchParams(), { replace: true }); };
  const o = opts.data;
  const from = data?.total ? (data.page - 1) * data.limit + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.limit) : 0;
  const n = (x) => ` (${fmtNum(x)})`;

  return (
    <>
      <PageHeader title="Productos" subtitle="Catálogo maestro del complejo: datos, imágenes, costo, IVA, utilidad y precio de venta."
        actions={<button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo producto</button>} />

      <div className="card mb-4 grid gap-3 p-3 sm:p-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_180px_180px_110px_170px_auto] xl:items-end">
        <ArticlePicker className="md:col-span-2 xl:col-span-1" search={search} filterParams={filterParams} selected={o?.articulo}
          articuloId={f.articulo} onPick={(p) => { search.clear(); update({ articulo: p.id, q: '' }); }} onClearArticle={() => update({ articulo: '' })} />
        <Field label="Proveedor">
          <select className={`input ${opts.loading ? 'opacity-70' : ''}`} value={f.proveedor} onChange={(e) => update({ proveedor: e.target.value })} aria-label="Proveedor">
            <option value="">Todos los proveedores{o ? n(o.total) : ''}</option>
            {(o?.sin_proveedor > 0 || f.proveedor === 'none') && <option value="none">Sin proveedor{n(o?.sin_proveedor || 0)}</option>}
            {o?.proveedores.map((p) => <option key={p.id} value={p.id}>{p.razon_social}{p.inactivo ? ' · inactivo' : ''}{n(p.productos)}</option>)}
          </select>
        </Field>
        <Field label="Categoría">
          <select className={`input ${opts.loading ? 'opacity-70' : ''}`} value={f.categoria} onChange={(e) => update({ categoria: e.target.value })} aria-label="Categoría">
            <option value="">Todas las categorías{o ? n(o.total) : ''}</option>
            {(o?.sin_categoria > 0 || f.categoria === 'none') && <option value="none">Sin categoría{n(o?.sin_categoria || 0)}</option>}
            {o?.categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}{c.eliminada ? ' · eliminada' : ''}{n(c.productos)}</option>)}
          </select>
        </Field>
        <Field label="Estado">
          <select className="input" value={f.estado} onChange={(e) => update({ estado: e.target.value })} aria-label="Estado">
            <option value="">Todos</option><option value="activo">Activos</option><option value="inactivo">Inactivos</option>
          </select>
        </Field>
        <Field label="Stock">
          <select className={`input ${opts.loading ? 'opacity-70' : ''}`} value={f.stock} onChange={(e) => update({ stock: e.target.value })} aria-label="Stock">
            <option value="">Todos</option>
            <option value="con">Con stock{o?.stock ? n(o.stock.con) : ''}</option>
            <option value="sin">Sin stock{o?.stock ? n(o.stock.sin) : ''}</option>
          </select>
        </Field>
        <button type="button" className="btn-ghost w-full xl:w-auto" disabled={!active} onClick={clear}><Icon name="x" />Limpiar filtros</button>
      </div>

      <ErrorBox error={error || opts.error} />
      {loading && !data ? <Loading /> : !data?.items.length ? (
        <Empty icon="box" title={active ? NO_RESULTS : 'Sin productos'}>
          {active ? <button type="button" className="text-brand-400 hover:text-brand-300" onClick={clear}>Limpiar filtros</button> : 'Cargá el primer producto con "Nuevo producto".'}
        </Empty>
      ) : (
        <div className={`transition-opacity duration-150 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          <p className="mb-2 text-xs text-slate-400" role="status">{fmtNum(from)}–{fmtNum(to)} de {fmtNum(data.total)} producto{data.total === 1 ? '' : 's'}{active ? ' con los filtros seleccionados' : ''}</p>
          {/* Phones / small tablets: cards */}
          <ul className="space-y-2 md:hidden">
            {data.items.map((p) => (
              <li key={p.id} className="card flex items-center gap-3 p-3">
                <Thumb src={p.imagen} />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 font-medium leading-snug text-white">{p.nombre_producto}</p>
                  <p className="num truncate text-xs text-slate-500">{p.sku}{p.marca ? ` · ${p.marca}` : ''}</p>
                  <p className="truncate text-xs text-slate-500"><Meta p={p} /></p>
                  <p className="num mt-0.5 text-sm text-white">{p.precio_venta != null ? fmtMoney(p.precio_venta) : '—'} {p.stock_total <= 0 ? <Badge tone="rose">Sin stock</Badge> : <span className="text-xs text-slate-400">· stock {fmtNum(p.stock_total)}</span>}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  {!p.activo && <Badge>Inactivo</Badge>}
                  <div className="flex gap-1.5">
                    {delBtn(p, 'min-h-[40px] min-w-[40px] px-0')}
                    <button className="btn-ghost min-h-[40px] px-3 text-xs" onClick={() => setEditing(p)}>Editar</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {/* Tablet / desktop: table */}
          <div className="table-wrap hidden md:block">
            <table className="tbl">
              <thead><tr><th className="w-14" /><th>SKU</th><th>Producto</th><th>Proveedor · Categoría</th><th className="text-right">Costo</th><th className="text-right">Precio venta</th><th className="text-right">Stock</th><th>Próx. vto.</th><th>Estado</th><th /></tr></thead>
              <tbody>
                {data.items.map((p) => (
                  <tr key={p.id}>
                    <td><Thumb src={p.imagen} /></td>
                    <td className="num text-slate-400">{p.sku}</td>
                    <td className="font-medium text-white">{p.nombre_producto}{p.marca && <span className="block text-xs font-normal text-slate-500">{p.marca} · {p.unidad_medida}</span>}</td>
                    <td className="max-w-[220px] text-xs text-slate-400"><Meta p={p} /></td>
                    <td className="num text-right">{fmtMoney(p.costo_base)}</td>
                    <td className="num text-right text-white">{p.precio_venta != null ? fmtMoney(p.precio_venta) : <span className="text-slate-600">—</span>}</td>
                    <td className="num text-right">{p.stock_total <= 0 ? <Badge tone="rose">Sin stock</Badge> : fmtNum(p.stock_total)}</td>
                    <td>{fmtDate(p.proximo_vencimiento)}</td>
                    <td><Badge tone={p.activo ? 'emerald' : 'slate'}>{p.activo ? 'Activo' : 'Inactivo'}</Badge></td>
                    <td className="text-right"><div className="flex justify-end gap-1.5"><button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setEditing(p)}>Editar</button>{delBtn(p, 'min-h-[36px] min-w-[36px] px-0')}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.pages > 1 && (
            <nav className="mt-3 flex items-center justify-between gap-2" aria-label="Paginación">
              <button type="button" className="btn-ghost" disabled={data.page <= 1 || loading} onClick={() => update({ pagina: data.page - 1 })}><Icon name="back" />Anterior</button>
              <span className="num text-sm text-slate-400">Página {fmtNum(data.page)} de {fmtNum(data.pages)}</span>
              <button type="button" className="btn-ghost" disabled={data.page >= data.pages || loading} onClick={() => update({ pagina: data.page + 1 })}>Siguiente<Icon name="arrow" /></button>
            </nav>
          )}
        </div>
      )}
      {/* Saving reloads the SAME page with the same filters (they are in the URL) and refreshes the filter counts */}
      {/* Deleting reloads the same page and the filter counts (no full page reload) */}
      {deleting && <DeleteProductModal product={deleting} onClose={() => setDeleting(null)} onDone={() => { setDeleting(null); reload(); opts.reload(); }} />}
      {editing && <ProductEditor productId={editing.id} onClose={() => setEditing(null)} onSaved={() => { reload(); opts.reload(); }} />}
    </>
  );
}

/**
 * "Artículo": free text that filters the grid (debounced) + suggestions compatible with the other filters
 * (GET /products/suggest). Picking a suggestion selects that exact article (the provider/category options then only
 * show the ones related to it). Keyboard: ↑ ↓ Enter Esc.
 */
function ArticlePicker({ className, search, filterParams, selected, articuloId, onPick, onClearArticle }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const { product_id: _ignored, ...others } = filterParams; // suggestions: every filter except the article itself
  const sug = useApi('/products/suggest', { params: { ...others, limit: 8 }, skip: !open || !search.active });
  const list = sug.data || [];
  const choose = (p) => { onPick(p); setOpen(false); };
  return (
    <Field label="Artículo" className={className}>
      {articuloId ? (
        <span className="flex min-h-[46px] items-center gap-2 rounded-xl border border-brand-400/40 bg-brand-400/10 px-3">
          <Icon name="box" className="h-4 w-4 shrink-0 text-brand-300" />
          <span className="min-w-0 flex-1 truncate text-sm text-white">{selected ? `${selected.nombre_producto} · ${selected.sku}` : `#${articuloId}`}</span>
          <button type="button" className="-mr-1 rounded-lg p-1.5 text-slate-300 hover:text-white" onClick={onClearArticle} aria-label="Quitar artículo"><Icon name="x" className="h-4 w-4" /></button>
        </span>
      ) : (
        <span className="relative block">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-10 pr-10" enterKeyHint="search" placeholder="Nombre, código o marca" value={search.text} autoComplete="off"
            role="combobox" aria-expanded={open && list.length > 0} aria-controls="articulo-sugerencias" aria-label="Buscar artículo"
            onChange={(e) => { search.onChange(e); setOpen(true); setHi(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
              if (!open || !list.length) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, list.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
              if (e.key === 'Enter') { e.preventDefault(); choose(list[hi]); }
            }} />
          {(search.pending || sug.loading) && <Spinner className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />}
          {open && search.active && (list.length > 0 || !sug.loading) && (
            <ul id="articulo-sugerencias" role="listbox" className="scroll-area absolute inset-x-0 top-full z-20 mt-1 max-h-72 rounded-xl border border-white/10 bg-ink-850 py-1 shadow-2xl">
              {list.length === 0 ? <li className="px-3 py-2 text-sm text-slate-500">Sin artículos compatibles con los filtros</li> : list.map((p, i) => (
                <li key={p.id} role="option" aria-selected={i === hi}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(p)} onMouseEnter={() => setHi(i)}
                    className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm ${i === hi ? 'bg-white/[0.06]' : ''}`}>
                    <span className="min-w-0"><span className="block truncate text-white">{p.nombre_producto}</span><span className="num text-xs text-slate-500">{p.sku}{p.marca ? ` · ${p.marca}` : ''}</span></span>
                    {!p.activo && <Badge>Inactivo</Badge>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </span>
      )}
    </Field>
  );
}

const Thumb = ({ src }) => <SafeImage src={src} className="h-10 w-10 shrink-0 rounded-lg bg-white object-cover object-center" />;

/** Provider(s) and category, tolerant to missing data (no provider, no category, deleted / inactive ones). */
function Meta({ p }) {
  const provs = p.proveedores || [];
  return (
    <>
      {provs.length ? provs.map((v, i) => <span key={v.id} className={v.inactivo ? 'text-slate-600 line-through' : ''}>{i ? ', ' : ''}{v.razon_social}</span>) : <span className="text-slate-600">Sin proveedor</span>}
      {' · '}
      {p.categoria ? <span className={p.categoria_eliminada ? 'text-slate-600 line-through' : ''}>{p.categoria}</span> : <span className="text-slate-600">Sin categoría</span>}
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
  // Avoid losing a half-filled new product: closing (X, backdrop, Escape) asks first if something was typed
  const dirty = useRef(false);
  const close = useCallback(() => {
    if (dirty.current && !window.confirm('Hay datos sin guardar en el producto. ¿Descartarlos?')) return;
    onClose();
  }, [onClose]);
  return (
    <Modal open onClose={close} title={id ? `Editar producto${detail.data ? ` · ${detail.data.sku}` : ''}` : 'Nuevo producto'} wide>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'datos', label: 'Datos y precios' }, { key: 'imagenes', label: `Imágenes${detail.data ? ` (${detail.data.imagenes.length})` : ''}` }]} />
      <div className="mt-4">
        {!loaded ? <Loading /> : tab === 'datos' ? (
          <ProductDataForm key={id || 'nuevo'} product={detail.data} onDirty={(v) => { dirty.current = v; }}
            onSaved={async (newId) => { dirty.current = false; onSaved(); if (!id) { setId(newId); setTab('imagenes'); } else { await detail.reload(); } }} />
        ) : id ? (
          <ImagesEditor product={detail.data} onChanged={async () => { await detail.reload(); onSaved(); }} />
        ) : <Empty icon="box" title="Guarde el producto primero">Las imágenes se cargan una vez creado el producto.</Empty>}
      </div>
    </Modal>
  );
}

const MAX_INITIAL_STOCK = 1_000_000;
const provLabel = (p) => p.razon_social;
const provSub = (p) => [p.contacto, p.cuit ? `CUIT ${p.cuit}` : 'CUIT pendiente', p.telefono].filter(Boolean).join(' · ');
const provFields = (p) => [p.razon_social, p.contacto, p.cuit, p.telefono];
const catLabel = (c) => c.nombre;
const catFields = (c) => [c.nombre];
const locLabel = (l) => `${l.codigo}${l.descripcion ? ` · ${l.descripcion}` : ''}`;
const locSub = (l) => `Pasillo ${l.pasillo} · Módulo ${l.modulo} · Nivel ${l.nivel} · Posición ${l.posicion} · ${l.estado === 'OCUPADA' ? `ocupada ${fmtNum(l.ocupado)}${l.capacidad ? `/${fmtNum(l.capacidad)}` : ''}` : 'libre'}${l.producto_slot ? ` · dedicada a ${l.producto_slot}` : ''}`;
const locFields = (l) => [l.codigo, l.descripcion, `pasillo ${l.pasillo}`, `modulo ${l.modulo}`, `nivel ${l.nivel}`, l.producto_slot];

/**
 * Product data form. Category: searchable select over GET /categories with quick creation. On a NEW product also:
 * provider (GET /providers?activos=1, quick creation via POST /providers) and initial stock + location
 * (GET /locations, quick creation via POST /locations). Every quick creation opens a stacked modal OUTSIDE this
 * <form>, so what was typed is kept. The server creates product, provider link and initial stock in ONE transaction.
 * Actions are shown only with their permission; the server checks them again.
 */
function ProductDataForm({ product, onSaved, onDirty }) {
  const isNew = !product;
  const { can } = useAuth();
  const canStock = isNew && can('inventario.gestionar');
  const cats = useApi('/categories');
  const provs = useApi('/providers', { params: { activos: '1' }, skip: !isNew });
  const locs = useApi('/locations', { skip: !canStock });
  const [f, setF] = useState(() => ({
    sku: '', nombre_producto: '', costo_base: '', unidad_medida: 'UN', activo: 1, alicuota_iva: 21, utilidad: 0,
    marca: '', descripcion: '', observaciones: '', category_id: '', ...(product || {}),
    precio_venta: product?.precio_venta ?? '', provider_id: '', stock_inicial: '0', location_id: '',
  }));
  const [quick, setQuick] = useState(null); // { kind: 'provider' | 'category' | 'location', text }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [touched, setTouched] = useState(false);
  const toast = useToast();
  const patch = (changes) => { setF((prev) => ({ ...prev, ...changes })); onDirty?.(true); };
  const set = (k) => (e) => patch({ [k]: e.target.type === 'checkbox' ? Number(e.target.checked) : e.target.value });
  const sug = suggested(f.costo_base, f.utilidad, f.alicuota_iva);
  const stockN = Number(f.stock_inicial);
  const stockError = f.stock_inicial === '' || (Number.isInteger(stockN) && stockN >= 0 && stockN <= MAX_INITIAL_STOCK) ? null
    : `Ingrese un número entero entre 0 y ${fmtNum(MAX_INITIAL_STOCK)}`;
  const needsLocation = canStock && stockN > 0 && !f.location_id;
  const habilitadas = useMemo(() => (locs.data || []).filter((l) => l.estado_operativo === 'HABILITADA' && l.activo), [locs.data]);

  const submit = async (e) => {
    e.preventDefault(); setTouched(true);
    if (stockError) { setErr(new Error(`Stock inicial: ${stockError}`)); return; }
    if (needsLocation) { setErr(new Error('Seleccione la ubicación inicial: el stock se registra en una ubicación del depósito')); return; }
    setBusy(true); setErr(null);
    try {
      const body = { ...f, category_id: f.category_id || null, precio_venta: f.precio_venta === '' ? undefined : f.precio_venta };
      delete body.imagenes; delete body.categorias; delete body.lista_precios; delete body.limites;
      if (!isNew || !f.provider_id) delete body.provider_id;
      if (!canStock || !(stockN > 0)) { delete body.stock_inicial; delete body.location_id; }
      let newId = product?.id;
      if (isNew) {
        const { data } = await api.post('/products', body);
        newId = data.id;
        toast(data.stock_inicial ? `Producto creado con ${fmtNum(data.stock_inicial.cantidad)} u. en ${data.stock_inicial.ubicacion}: ahora puede cargar sus imágenes` : 'Producto creado: ahora puede cargar sus imágenes');
      } else {
        await api.put(`/products/${product.id}`, body);
        toast('Producto actualizado');
      }
      onSaved(newId);
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  // Quick creations: the list is reloaded and the new record selected; the rest of the form is untouched
  const created = {
    provider: async (p) => { setQuick(null); await provs.reload(); patch({ provider_id: p.id }); },
    category: async (c) => { setQuick(null); await cats.reload(); patch({ category_id: c.id }); },
    location: async (codigo) => {
      const { data } = await api.get('/locations');
      const loc = data.find((l) => l.codigo === codigo);
      await locs.reload();
      setQuick(null);
      if (loc) patch({ location_id: loc.id });
    },
  };
  return (
    <>
    <form onSubmit={submit} className="space-y-5">
      <section className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
        <Field label="SKU"><input className="input num" required value={f.sku} onChange={set('sku')} /></Field>
        <Field label="Unidad de medida">
          <select className="input" value={f.unidad_medida} onChange={set('unidad_medida')}>
            {['UN', 'PACK', 'CAJA', 'KG', 'LT', 'BULTO'].map((u) => <option key={u}>{u}</option>)}
          </select>
        </Field>
        <Field label="Nombre" className="sm:col-span-2"><input className="input" required value={f.nombre_producto} onChange={set('nombre_producto')} /></Field>
        <Field label="Marca"><input className="input" value={f.marca || ''} onChange={set('marca')} maxLength={80} /></Field>
        <Field label="Categoría">
          <SearchSelect label="Categoría" items={cats.data} loading={cats.loading} value={f.category_id} onChange={(c) => patch({ category_id: c?.id || '' })}
            getLabel={catLabel} getFields={catFields} placeholder="Buscar categoría…" emptyLabel="No hay categorías con ese nombre"
            createLabel="Crear categoría" onCreate={can('productos.gestionar') || can('catalogo.gestionar') ? (text) => setQuick({ kind: 'category', text }) : undefined} />
        </Field>
        {isNew && (
          <Field label="Proveedor" className="sm:col-span-2">
            <SearchSelect label="Proveedor" items={provs.data} loading={provs.loading} value={f.provider_id} onChange={(p) => patch({ provider_id: p?.id || '' })}
              getLabel={provLabel} getSub={provSub} getFields={provFields} placeholder="Buscar por razón social, contacto, CUIT o teléfono…"
              emptyLabel="No hay proveedores activos con esa búsqueda"
              createLabel="Crear proveedor" onCreate={can('proveedores.gestionar') ? (text) => setQuick({ kind: 'provider', text }) : undefined} />
          </Field>
        )}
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

      {canStock && (
        <section className="rounded-2xl border border-white/[0.07] p-4">
          <h3 className="font-semibold text-white">Stock inicial</h3>
          <p className="mb-3 text-xs text-slate-400">Opcional. Ingresa al depósito con un movimiento de ajuste «Alta inicial de producto» en la ubicación elegida (lote STOCK-INICIAL).</p>
          <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)] [&>*]:min-w-0">
            <Field label="Stock inicial (unidades)">
              <input className={`input num ${touched && stockError ? 'border-rose-400/50' : ''}`} type="number" inputMode="numeric" step="1" min="0" max={MAX_INITIAL_STOCK}
                value={f.stock_inicial} onChange={set('stock_inicial')} onKeyDown={(e) => ['-', '+', 'e', 'E', '.', ','].includes(e.key) && e.preventDefault()} aria-invalid={Boolean(stockError)} />
              {stockError && <span className="mt-1 block text-xs text-rose-300">{stockError}</span>}
            </Field>
            <Field label={`Ubicación inicial${stockN > 0 ? ' *' : ''}`}>
              <SearchSelect label="Ubicación inicial" items={habilitadas} loading={locs.loading} value={f.location_id} onChange={(l) => patch({ location_id: l?.id || '' })}
                getLabel={locLabel} getSub={locSub} getFields={locFields} placeholder="Buscar ubicación: A-01-02, pasillo A, descripción…"
                emptyLabel="No hay ubicaciones habilitadas con esa búsqueda" invalid={touched && needsLocation}
                createLabel="Crear ubicación" onCreate={can('racks.gestionar') ? () => setQuick({ kind: 'location' }) : undefined} />
              {touched && needsLocation && <span className="mt-1 block text-xs text-rose-300">Obligatoria cuando hay stock inicial</span>}
            </Field>
          </div>
        </section>
      )}

      {!isNew && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={Boolean(f.activo)} onChange={set('activo')} />Activo (visible en catálogo)</label>}
      <ErrorBox error={err} />
      <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
    </form>
    {/* Quick creations: outside the <form> (no nested forms), stacked over the product modal */}
    {quick?.kind === 'provider' && <ProviderQuickModal initial={quick.text} onClose={() => setQuick(null)} onCreated={created.provider} />}
    {quick?.kind === 'category' && <CategoryQuickModal initial={quick.text} onClose={() => setQuick(null)} onCreated={created.category} />}
    {quick?.kind === 'location' && <LocationQuickModal onClose={() => setQuick(null)} onCreated={created.location} />}
    </>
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
        <SafeImage src={src} label="No se pudo cargar: reemplácela" className={`h-full w-full bg-white object-contain ${preview ? 'opacity-60' : ''}`} />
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
