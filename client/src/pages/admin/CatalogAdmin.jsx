import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';

const TABS = [['config', 'Configuración'], ['productos', 'Productos'], ['categorias', 'Categorías'], ['pedidos', 'Pedidos recibidos'], ['revista', 'Revista']];

/** Catálogo → administración del catálogo digital y la revista (permiso catalogo.gestionar). */
export default function CatalogAdmin() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'config';
  const settings = useApi('/catalog-admin/settings');
  const publicUrl = settings.data ? `${window.location.origin}/c/${settings.data.slug}` : '';
  return (
    <>
      <PageHeader title="Catálogo digital" subtitle="Catálogo web con pedido por WhatsApp, email o formulario, y revista descargable."
        actions={settings.data && (settings.data.publico
          ? <a className="btn-ghost" href={publicUrl} target="_blank" rel="noreferrer">Ver catálogo público</a>
          : <Badge tone="amber">No publicado</Badge>)} />
      <Tabs value={tab} onChange={(k) => setParams({ tab: k })} tabs={TABS.map(([key, label]) => ({ key, label }))} />
      {tab === 'config' && <Settings s={settings} publicUrl={publicUrl} />}
      {tab === 'productos' && <Products />}
      {tab === 'categorias' && <Categories />}
      {tab === 'pedidos' && <Requests />}
      {tab === 'revista' && settings.data && <MagazineGenerator slug={settings.data.slug} publico={Boolean(settings.data.publico)} />}
    </>
  );
}

/** Subida de imagen reutilizable (input oculto + botón). */
function UploadButton({ url, onDone, label = 'Subir imagen', extra }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const fd = new FormData();
    fd.append('imagen', file);
    for (const [k, v] of Object.entries(extra || {})) fd.append(k, v);
    setBusy(true);
    try { await api.post(url, fd); toast('Imagen cargada'); onDone?.(); } catch (err) { toast(err.message, 'rose'); } finally { setBusy(false); }
  };
  return (
    <>
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={pick} />
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => ref.current.click()}>{busy ? <Spinner /> : <><Icon name="plus" />{label}</>}</button>
    </>
  );
}

function Settings({ s, publicUrl }) {
  const channels = useApi('/channels');
  const banners = useApi('/catalog-admin/banners');
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  useEffect(() => { if (s.data) setF({ ...s.data, whatsapp: s.data.whatsapp || '', email_pedidos: s.data.email_pedidos || '', subtitulo: s.data.subtitulo || '', sales_channel_id: s.data.sales_channel_id || '' }); }, [s.data]);
  if (!f) return <Loading />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.put('/catalog-admin/settings', f); toast('Catálogo actualizado'); s.reload(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const removeBanner = async (id) => { try { await api.delete(`/catalog-admin/banners/${id}`); banners.reload(); } catch (e) { toast(e.message, 'rose'); } };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <form onSubmit={save} className="card min-w-0 space-y-4 p-5">
        <label className="flex items-center justify-between gap-4 rounded-xl bg-white/[0.03] p-4">
          <span className="min-w-0"><span className="block font-medium text-white">Publicar catálogo</span><span className="text-sm text-slate-400">Visible sin iniciar sesión en <span className="num break-all text-brand-300">{publicUrl}</span></span></span>
          <input type="checkbox" className="h-5 w-5 accent-brand-400" checked={Boolean(f.publico)} onChange={set('publico')} />
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Título"><input className="input" required value={f.titulo} onChange={set('titulo')} /></Field>
          <Field label="Dirección pública (/c/…)"><input className="input num" required value={f.slug} onChange={set('slug')} /></Field>
        </div>
        <Field label="Subtítulo"><input className="input" value={f.subtitulo} onChange={set('subtitulo')} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="WhatsApp para pedidos (con código de país)"><input className="input num" inputMode="tel" placeholder="5491155550000" value={f.whatsapp} onChange={set('whatsapp')} /></Field>
          <Field label="Email para pedidos"><input className="input" type="email" value={f.email_pedidos} onChange={set('email_pedidos')} /></Field>
        </div>
        <Field label="Precios publicados (canal)">
          <select className="input" value={f.sales_channel_id} onChange={set('sales_channel_id')}>
            <option value="">Minorista (predeterminado)</option>
            {channels.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
        </Field>
        <div className="flex flex-wrap gap-6 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-400" checked={Boolean(f.mostrar_precios)} onChange={set('mostrar_precios')} />Mostrar precios</label>
          <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-400" checked={Boolean(f.mostrar_stock)} onChange={set('mostrar_stock')} />Mostrar stock disponible</label>
        </div>
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
      </form>

      <div className="min-w-0 space-y-6">
        <section className="card p-5">
          <h3 className="mb-3 font-semibold text-white">Logo</h3>
          <div className="flex items-center gap-4">
            {s.data.logo ? <img src={s.data.logo.thumb} alt="Logo" className="h-16 w-16 rounded-xl bg-white object-contain" /> : <div className="grid h-16 w-16 place-items-center rounded-xl bg-white/5 text-xs text-slate-500">Sin logo</div>}
            <UploadButton url="/catalog-admin/logo" label="Cambiar logo" onDone={s.reload} />
          </div>
        </section>
        <section className="card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-white">Banners</h3><UploadButton url="/catalog-admin/banners" label="Agregar" onDone={banners.reload} /></div>
          <p className="mb-3 text-xs text-slate-500">Formato 3:1. El primero se usa en la portada de la revista.</p>
          <ul className="space-y-2">
            {banners.data?.map((b) => (
              <li key={b.id} className="flex items-center gap-2">
                <img src={b.thumb} alt="" className="aspect-[3/1] w-full rounded-lg object-cover" />
                <button className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-rose-300" onClick={() => removeBanner(b.id)} aria-label="Quitar banner"><Icon name="x" /></button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function Products() {
  const { data, loading, reload } = useApi('/catalog-admin/products');
  const cats = useApi('/catalog-admin/categories');
  const [editing, setEditing] = useState(null);
  if (loading && !data) return <Loading />;
  return (
    <>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data?.map((p) => {
          const main = p.imagenes.find((i) => i.es_principal);
          return (
            <li key={p.id}>
              <button className="card flex w-full items-center gap-4 p-3 text-left transition-colors duration-150 hover:bg-ink-850" onClick={() => setEditing(p)}>
                {main ? <img src={main.thumb} alt="" className="h-20 w-20 shrink-0 rounded-xl bg-white object-cover object-center" /> : <div className="grid h-20 w-20 shrink-0 place-items-center rounded-xl bg-white/5 text-xs text-slate-500">Sin imagen</div>}
                <span className="min-w-0">
                  <span className="block truncate font-medium text-white">{p.nombre_producto}</span>
                  <span className="block truncate text-xs text-slate-500">{cats.data?.find((c) => c.id === p.category_id)?.nombre || 'Sin categoría'} · {p.imagenes.length} imagen(es)</span>
                  {p.destacado ? <Badge tone="brand" className="mt-1">Destacado</Badge> : null}
                  {!p.descripcion && <span className="mt-1 block text-xs text-amber-300">Falta descripción</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {editing && <ProductCatalogModal product={editing} categories={cats.data || []} onClose={() => setEditing(null)} onChanged={async () => { await reload(); }} />}
    </>
  );
}

function ProductCatalogModal({ product, categories, onClose, onChanged }) {
  const { data } = useApi('/catalog-admin/products');
  const p = data?.find((x) => x.id === product.id) || product;
  const [f, setF] = useState({ descripcion: product.descripcion || '', category_id: product.category_id || '', destacado: Boolean(product.destacado) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [, force] = useState(0);
  const toast = useToast();
  const refresh = async () => { await onChanged(); force((n) => n + 1); };
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.put(`/catalog-admin/products/${product.id}`, f); toast('Producto actualizado'); await onChanged(); onClose(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const act = async (fn) => { try { await fn(); await refresh(); } catch (e) { toast(e.message, 'rose'); } };

  return (
    <Modal open onClose={onClose} title={product.nombre_producto} wide>
      <div className="grid gap-6 md:grid-cols-2">
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-white">Imágenes</h3>
            <UploadButton url={`/catalog-admin/products/${product.id}/images`} onDone={refresh} />
          </div>
          <p className="mb-3 text-xs text-slate-500">JPG, PNG o WEBP hasta 5 MB. Se optimizan y se les quitan los metadatos.</p>
          <ul className="grid grid-cols-3 gap-2">
            {(data ? p.imagenes : product.imagenes).map((i) => (
              <li key={i.id} className={`relative overflow-hidden rounded-xl border-2 ${i.es_principal ? 'border-brand-400' : 'border-transparent'}`}>
                <img src={i.thumb} alt="" className="aspect-square w-full bg-white object-cover object-center" />
                <div className="absolute inset-x-0 bottom-0 flex justify-between bg-ink-950/75 p-1">
                  {!i.es_principal ? <button className="rounded px-1.5 text-[11px] text-brand-300 hover:bg-white/10" onClick={() => act(() => api.patch(`/catalog-admin/images/${i.id}/main`))}>Principal</button> : <span className="px-1.5 text-[11px] text-brand-300">Principal</span>}
                  <button className="rounded px-1.5 text-[11px] text-rose-300 hover:bg-white/10" onClick={() => act(() => api.delete(`/catalog-admin/images/${i.id}`))} aria-label="Quitar imagen">Quitar</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
        <form onSubmit={save} className="space-y-4">
          <Field label="Descripción breve"><textarea className="input min-h-[100px]" maxLength={500} value={f.descripcion} onChange={(e) => setF({ ...f, descripcion: e.target.value })} /></Field>
          <Field label="Categoría">
            <select className="input" value={f.category_id} onChange={(e) => setF({ ...f, category_id: e.target.value })}>
              <option value="">Sin categoría</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={f.destacado} onChange={(e) => setF({ ...f, destacado: e.target.checked })} />Producto destacado (primero en el catálogo y sección propia en la revista)</label>
          <ErrorBox error={err} />
          <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
        </form>
      </div>
    </Modal>
  );
}

function Categories() {
  const { data, loading, reload } = useApi('/catalog-admin/categories');
  const [nombre, setNombre] = useState('');
  const toast = useToast();
  const add = async (e) => { e.preventDefault(); try { await api.post('/catalog-admin/categories', { nombre, orden: (data?.length || 0) }); setNombre(''); reload(); } catch (e2) { toast(e2.message, 'rose'); } };
  const upd = async (c, body) => { try { await api.put(`/catalog-admin/categories/${c.id}`, body); reload(); } catch (e) { toast(e.message, 'rose'); } };
  /** Intercambia la posición con la vecina (orden = índice): estable aunque hubiera órdenes repetidos. */
  const move = async (i, dir) => {
    try {
      await api.put(`/catalog-admin/categories/${data[i].id}`, { orden: i + dir });
      await api.put(`/catalog-admin/categories/${data[i + dir].id}`, { orden: i });
      reload();
    } catch (e) { toast(e.message, 'rose'); }
  };
  const del = async (c) => { if (!window.confirm(`¿Dar de baja "${c.nombre}"? Sus productos quedan sin categoría.`)) return; try { await api.delete(`/catalog-admin/categories/${c.id}`); reload(); } catch (e) { toast(e.message, 'rose'); } };
  if (loading && !data) return <Loading />;
  return (
    <div className="max-w-2xl space-y-4">
      <form onSubmit={add} className="flex gap-2"><input className="input" required placeholder="Nueva categoría" value={nombre} onChange={(e) => setNombre(e.target.value)} /><button className="btn-primary shrink-0">Agregar</button></form>
      {data?.length === 0 ? <Empty icon="tag" title="Sin categorías" /> : (
        <ul className="card divide-y divide-white/[0.06]">
          {data?.map((c, i) => (
            <li key={c.id} className="flex items-center gap-3 px-4 py-3">
              <div className="flex flex-col">
                <button className="text-xs text-slate-500 hover:text-white disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Subir">▲</button>
                <button className="text-xs text-slate-500 hover:text-white disabled:opacity-30" disabled={i === data.length - 1} onClick={() => move(i, 1)} aria-label="Bajar">▼</button>
              </div>
              <span className="flex-1 text-white">{c.nombre} <span className="text-xs text-slate-500">· {fmtNum(c.productos)} productos</span></span>
              <label className="flex items-center gap-1.5 text-xs text-slate-400"><input type="checkbox" className="accent-brand-400" checked={Boolean(c.activo)} onChange={(e) => upd(c, { activo: e.target.checked })} />visible</label>
              <button className="btn-danger min-h-[32px] px-3 text-xs" onClick={() => del(c)}>Baja</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const REQ_ESTADOS = { NUEVO: 'amber', CONTACTADO: 'sky', CONVERTIDO: 'emerald', DESCARTADO: 'slate' };
const CANAL = { WHATSAPP: 'WhatsApp', EMAIL: 'Email', FORMULARIO: 'Formulario', INTERNO: 'Pedido interno' };

function Requests() {
  const [estado, setEstado] = useState('');
  const { data, loading, reload } = useApi('/catalog-admin/requests', { params: estado ? { estado } : {} });
  const toast = useToast();
  const setState = async (r, e) => { try { await api.patch(`/catalog-admin/requests/${r.id}`, { estado: e }); reload(); } catch (err) { toast(err.message, 'rose'); } };
  return (
    <>
      <Tabs value={estado} onChange={setEstado} tabs={[{ key: '', label: 'Todos' }, ...Object.keys(REQ_ESTADOS).map((k) => ({ key: k, label: k.charAt(0) + k.slice(1).toLowerCase() }))]} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="inbox" title="Sin pedidos del catálogo" /> : (
        <ul className="space-y-3">
          {data?.map((r) => (
            <li key={r.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium text-white">#{r.id} · {r.nombre} <Badge className="ml-1">{CANAL[r.canal]}</Badge>{r.order_id && <span className="ml-2 text-xs text-slate-400">Pedido #{r.order_id}</span>}</p>
                  <p className="text-xs text-slate-400">{fmtDateTime(r.created_at)}{r.telefono ? ` · ${r.telefono}` : ''}{r.email ? ` · ${r.email}` : ''}{r.canal === 'EMAIL' ? (r.email_enviado ? ' · email enviado' : ' · email no enviado (sin SMTP)') : ''}</p>
                  {r.mensaje && <p className="mt-1 text-sm text-slate-300">“{r.mensaje}”</p>}
                </div>
                <div className="flex items-center gap-2">
                  {r.total_estimado !== null && <span className="num text-sm text-white">{fmtMoney(r.total_estimado)}</span>}
                  <select className="input h-9 w-40 py-1 text-sm" value={r.estado} onChange={(e) => setState(r, e.target.value)} aria-label="Estado">
                    {Object.keys(REQ_ESTADOS).map((k) => <option key={k} value={k}>{k.charAt(0) + k.slice(1).toLowerCase()}</option>)}
                  </select>
                </div>
              </div>
              <p className="mt-2 text-sm text-slate-400">{r.items.map((i) => `${i.cantidad} × ${i.nombre_producto}`).join(' · ')}</p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function MagazineGenerator({ slug, publico }) {
  const cats = useApi('/catalog-admin/categories');
  const [o, setO] = useState({ portada: true, destacados: true, banners: true, categorias: null });
  const sel = o.categorias ?? (cats.data || []).map((c) => c.id);
  const qs = new URLSearchParams({
    ...(o.portada ? {} : { portada: '0' }), ...(o.destacados ? {} : { destacados: '0' }), ...(o.banners ? {} : { banners: '0' }),
    ...(o.categorias ? { categorias: sel.join(',') } : {}),
  }).toString();
  const toggleCat = (id) => setO({ ...o, categorias: sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id] });
  return (
    <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
      <section className="card min-w-0 space-y-4 p-5">
        <h3 className="font-semibold text-white">Contenido</h3>
        {[['portada', 'Portada con logo y título'], ['banners', 'Banner en la portada'], ['destacados', 'Sección de productos destacados']].map(([k, l]) => (
          <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />{l}</label>
        ))}
        <div>
          <p className="label">Categorías</p>
          <div className="flex flex-wrap gap-2">
            {cats.data?.map((c) => (
              <button key={c.id} type="button" aria-pressed={sel.includes(c.id)} onClick={() => toggleCat(c.id)}
                className={`min-h-[36px] rounded-xl px-3 text-sm transition-colors duration-150 ${sel.includes(c.id) ? 'bg-brand-400 text-ink-950' : 'bg-white/[0.04] text-slate-300'}`}>{c.nombre}</button>
            ))}
          </div>
        </div>
      </section>
      <section className="card flex flex-col justify-center gap-3 p-6 text-center">
        <Icon name="layers" className="mx-auto h-10 w-10 text-brand-400" />
        <p className="text-slate-300">La revista usa las mismas fichas del catálogo, con precios vigentes al momento de generarla.</p>
        {!publico && <p className="text-sm text-amber-300">Publicá el catálogo (pestaña Configuración) para habilitar la revista.</p>}
        <div className="flex flex-col justify-center gap-2 sm:flex-row">
          <a className={`btn-ghost ${publico ? '' : 'pointer-events-none opacity-50'}`} href={`/c/${slug}/revista?${qs}`} target="_blank" rel="noreferrer">Ver versión web</a>
          <a className={`btn-primary ${publico ? '' : 'pointer-events-none opacity-50'}`} href={`/api/public/catalog/${slug}/revista.pdf?${qs}${qs ? '&' : ''}descargar=1`}>Descargar catálogo PDF</a>
        </div>
      </section>
    </div>
  );
}
