import { memo, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import { scopeBase, useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner } from '../../components/ui';
import { fmtMoney, fmtNum } from '../../utils/format';

const LIMIT = 24;
const ESTADOS = [['', 'Todos'], ['con', 'Con stock'], ['sin', 'Sin stock'], ['bajo', 'Bajo mínimo']];

/**
 * "Nuestros productos": e-commerce catalog of the products assigned to the point of sale.
 * PV: its own (/pv/nuestros-productos). Depot: any PV's (/app/puntos-venta/:id/catalogo).
 * Server pagination with incremental loading ("Ver más"), token search (any order, without accents),
 * combinable filters, lazy images (400px thumbnail in cards) and detail with a carousel.
 */
export default function OurProducts() {
  const { user } = useAuth();
  const base = scopeBase(user);
  const params = useParams();
  const isPv = user.rol === 'PUNTO_VENTA';
  const posId = isPv ? user.point_of_sale_id : Number(params.id);
  const search = useSmartSearch();
  const [f, setF] = useState({ category_id: '', marca: '', stock: '' });
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(null);
  const filters = { ...f, q: search.query };
  const key = JSON.stringify(filters);
  // The page belongs to a set of filters: when they change it goes back to 1 in the same render (no stale page request)
  const [pager, setPager] = useState({ key, page: 1 });
  const page = pager.key === key ? pager.page : 1;
  const { data, loading, error } = useApi(`/points-of-sale/${posId}/catalog`, {
    params: Object.fromEntries(Object.entries({ ...filters, page, limit: LIMIT }).filter(([, v]) => v)),
  });

  // Page 1 replaces the list; the following ones are appended (incremental loading)
  useEffect(() => {
    if (!data) return;
    setItems((prev) => (data.page === 1 ? data.items : [...prev, ...data.items.filter((x) => !prev.some((y) => y.id === x.id))]));
  }, [data]);

  const set = (k) => (e) => setF((prev) => ({ ...prev, [k]: e.target.value }));
  const onOpen = useCallback((id) => setOpen(id), []);
  const facets = data?.facets;

  return (
    <>
      {!isPv && <Link to={`${base}/puntos-venta/${posId}`} className="mb-4 inline-flex items-center gap-1 text-sm text-slate-400 hover:text-white"><Icon name="back" className="h-4 w-4" />Stock del punto de venta</Link>}
      <PageHeader title="Nuestros productos" subtitle="Catálogo del punto de venta con precio y stock disponible." />

      <div className="card mb-5 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
        <label className="relative block sm:col-span-2 lg:col-span-2">
          <span className="label">Buscar</span>
          <Icon name="search" className="pointer-events-none absolute bottom-3.5 left-3.5 h-4 w-4 text-slate-500" />
          <input className="input pl-10" placeholder="Nombre, código, marca o descripción" value={search.text} onChange={search.onChange} aria-label="Buscar productos" />
        </label>
        <Field label="Categoría">
          <select className="input" value={f.category_id} onChange={set('category_id')}>
            <option value="">Todas</option>
            {facets?.categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre} ({c.n})</option>)}
          </select>
        </Field>
        <Field label="Marca">
          <select className="input" value={f.marca} onChange={set('marca')} disabled={!facets?.marcas.length}>
            <option value="">{facets?.marcas.length ? 'Todas' : 'Sin marcas cargadas'}</option>
            {facets?.marcas.map((m) => <option key={m.marca} value={m.marca}>{m.marca} ({m.n})</option>)}
          </select>
        </Field>
        <Field label="Estado">
          <select className="input" value={f.stock} onChange={set('stock')}>
            {ESTADOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
      </div>

      <ErrorBox error={error} />
      {data && <p className="mb-3 text-sm text-slate-400">{fmtNum(data.total)} producto{data.total === 1 ? '' : 's'}</p>}
      {loading && !items.length ? <Loading /> : !items.length ? (
        <Empty icon="box" title="Sin productos">{search.active || f.category_id || f.marca || f.stock ? 'Pruebe con otros filtros.' : 'El depósito todavía no asignó productos a este punto de venta.'}</Empty>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((p) => <ProductCard key={p.id} p={p} onOpen={onOpen} />)}
        </ul>
      )}
      {data && data.page < data.pages && (
        <button type="button" className="btn-ghost mt-5 w-full" disabled={loading} onClick={() => setPager({ key, page: page + 1 })}>
          {loading ? <Spinner /> : `Ver más (${fmtNum(data.total - items.length)} restantes)`}
        </button>
      )}
      {open && <ProductDetail posId={posId} id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

const stockBadge = (p) => (p.stock <= 0
  ? <Badge tone="rose">Sin stock</Badge>
  : p.stock_minimo !== null && p.stock < p.stock_minimo ? <Badge tone="amber">Stock {fmtNum(p.stock)}</Badge> : <Badge tone="emerald">Stock {fmtNum(p.stock)}</Badge>);

/** Product card. Memoized: loading more pages does not re-render the ones already shown. */
const ProductCard = memo(function ProductCard({ p, onOpen }) {
  return (
    <li className="card flex flex-col overflow-hidden">
      <button type="button" className="relative block aspect-square bg-white" onClick={() => onOpen(p.id)} aria-label={`Ver ${p.nombre_producto}`}>
        {p.imagen
          ? <img src={p.imagen.thumb} alt={p.nombre_producto} loading="lazy" decoding="async" width="480" height="480" className="h-full w-full object-cover object-center" />
          : <span className="grid h-full w-full place-items-center bg-white/[0.03] text-slate-600"><Icon name="box" className="h-10 w-10" /></span>}
        {p.imagenes > 1 && <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">{p.imagenes} fotos</span>}
      </button>
      <div className="flex flex-1 flex-col gap-1.5 p-3">
        <p className="line-clamp-2 text-sm font-medium leading-snug text-white">{p.nombre_producto}</p>
        <p className="num text-[11px] text-slate-500">{p.sku}{p.categoria ? ` · ${p.categoria}` : ''}</p>
        <p className="num text-lg font-semibold text-white">{p.precio != null ? fmtMoney(p.precio) : <span className="text-sm font-normal text-slate-500">Sin precio</span>}</p>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
          {stockBadge(p)}
          <button type="button" className="text-xs text-brand-300 hover:underline" onClick={() => onOpen(p.id)}>Ver detalle</button>
        </div>
      </div>
    </li>
  );
});

/** Detail with a gallery: carousel (arrows, thumbnails, keyboard and swipe on phones). */
function ProductDetail({ posId, id, onClose }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState(null);
  const [idx, setIdx] = useState(0);
  const [touchX, setTouchX] = useState(null);
  useEffect(() => {
    const c = new AbortController();
    api.get(`/points-of-sale/${posId}/catalog/${id}`, { signal: c.signal }).then((r) => setP(r.data)).catch((e) => { if (!e.canceled) setErr(e); });
    return () => c.abort();
  }, [posId, id]);
  const n = p?.imagenes.length || 0;
  const go = useCallback((d) => setIdx((i) => (n ? (i + d + n) % n : 0)), [n]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  return (
    <Modal open onClose={onClose} title={p?.nombre_producto || 'Producto'} wide>
      <ErrorBox error={err} />
      {!p ? (!err && <Loading />) : (
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <div className="relative aspect-square overflow-hidden rounded-2xl bg-white"
              onTouchStart={(e) => setTouchX(e.touches[0].clientX)}
              onTouchEnd={(e) => { if (touchX !== null) { const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); } setTouchX(null); }}>
              {n ? <img key={p.imagenes[idx].id} src={p.imagenes[idx].url} alt={p.nombre_producto} decoding="async" className="h-full w-full object-contain" />
                : <span className="grid h-full w-full place-items-center bg-white/[0.03] text-slate-600"><Icon name="box" className="h-16 w-16" /></span>}
              {n > 1 && (
                <>
                  <button type="button" className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white" onClick={() => go(-1)} aria-label="Imagen anterior"><Icon name="back" /></button>
                  <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white" onClick={() => go(1)} aria-label="Imagen siguiente"><Icon name="arrow" /></button>
                  <span className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">{idx + 1} / {n}</span>
                </>
              )}
            </div>
            {n > 1 && (
              <div className="mt-2 flex gap-2 overflow-x-auto">
                {p.imagenes.map((im, k) => (
                  <button key={im.id} type="button" onClick={() => setIdx(k)} aria-label={`Imagen ${k + 1}`}
                    className={`h-16 w-16 shrink-0 overflow-hidden rounded-xl border-2 bg-white ${k === idx ? 'border-brand-400' : 'border-transparent'}`}>
                    <img src={im.thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover object-center" />
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-3 text-sm">
            <p className="num text-xs text-slate-500">{p.sku} · {p.unidad_medida}</p>
            <p className="num text-3xl font-semibold text-white">{p.precio != null ? fmtMoney(p.precio) : 'Sin precio'}</p>
            <div>{stockBadge(p)}</div>
            <dl className="grid grid-cols-2 gap-2">
              {[['Categoría', p.categoria], ['Marca', p.marca]].map(([k, v]) => (
                <div key={k} className="rounded-xl bg-white/[0.03] px-3 py-2"><dt className="text-[11px] uppercase tracking-wider text-slate-500">{k}</dt><dd className="text-slate-100">{v || '—'}</dd></div>
              ))}
            </dl>
            {p.descripcion && <p className="whitespace-pre-line text-slate-300">{p.descripcion}</p>}
            {p.observaciones && <p className="rounded-xl bg-amber-400/[0.06] px-3 py-2 text-amber-100"><span className="text-amber-300">Observaciones:</span> {p.observaciones}</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}
