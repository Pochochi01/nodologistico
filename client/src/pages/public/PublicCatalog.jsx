import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import CatalogCard from '../../components/CatalogCard';
import { smartFilter } from '../../utils/search';
import Icon from '../../components/Icon';
import { ErrorBox, Field, Loading, Modal, QtyStepper, Spinner } from '../../components/ui';
import { fmtMoney, fmtNum } from '../../utils/format';
import SafeImage from '../../components/SafeImage';

const cartKey = (slug) => `nl_cart_${slug}`;
const readCart = (slug) => { try { return JSON.parse(localStorage.getItem(cartKey(slug))) || {}; } catch { return {}; } };
const writeCart = (slug, c) => { try { localStorage.setItem(cartKey(slug), JSON.stringify(c)); } catch { /* modo privado */ } };

/** Catálogo digital público /c/:slug — cards, filtros por categoría, carrito y envío del pedido. */
export default function PublicCatalog() {
  const { slug } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [cart, setCart] = useState(() => readCart(slug));
  const [cartOpen, setCartOpen] = useState(false);

  useEffect(() => {
    api.get(`/public/catalog/${slug}`).then((r) => { setData(r.data); document.title = r.data.catalogo.titulo; }).catch(setError);
  }, [slug]);
  useEffect(() => { writeCart(slug, cart); }, [slug, cart]);

  const list = useMemo(() => smartFilter((data?.productos || []).filter((p) => !cat || String(p.category_id) === cat),
    q, (p) => [p.nombre, p.sku, p.descripcion]), [data, cat, q]);
  const items = Object.entries(cart).filter(([, n]) => n > 0).map(([id, n]) => ({ p: data?.productos.find((x) => x.id === Number(id)), cantidad: n })).filter((i) => i.p);
  const count = items.reduce((a, i) => a + i.cantidad, 0);
  const total = items.reduce((a, i) => a + (i.p.precio || 0) * i.cantidad, 0);

  if (error) return <div className="mx-auto max-w-lg px-4 py-24 text-center"><h1 className="text-2xl font-bold text-white">Catálogo no disponible</h1><p className="mt-2 text-slate-400">{error.status === 404 ? 'El enlace no existe o el catálogo no está publicado.' : error.message}</p></div>;
  if (!data) return <Loading />;
  const c = data.catalogo;

  return (
    <div className="min-h-dvh pb-28">
      <header className="sticky top-0 z-20 border-b border-white/[0.06] bg-ink-950/85 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {c.logo && <img src={c.logo.thumb} alt="" className="h-10 w-10 rounded-lg bg-white object-contain" />}
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold text-white">{c.titulo}</h1>
              {c.subtitulo && <p className="truncate text-xs text-slate-400">{c.subtitulo}</p>}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link to={`/c/${slug}/revista`} className="btn-ghost hidden min-h-[40px] sm:inline-flex">Revista</Link>
            <button className="btn-primary min-h-[40px]" onClick={() => setCartOpen(true)} aria-label={`Ver pedido, ${count} unidades`}>
              <Icon name="cart" /><span className="num">{count}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 sm:px-6">
        {data.banners.length > 0 && (
          <div className="-mx-4 mt-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            {data.banners.map((b) => (
              <figure key={b.id} className="relative w-[90%] shrink-0 snap-center overflow-hidden rounded-2xl sm:w-full">
                <img src={b.url} alt={b.titulo || ''} className="aspect-[3/1] w-full object-cover" />
                {b.titulo && <figcaption className="absolute bottom-3 left-4 rounded-lg bg-ink-950/70 px-3 py-1.5 text-sm font-semibold text-white backdrop-blur">{b.titulo}</figcaption>}
              </figure>
            ))}
          </div>
        )}

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="relative flex-1">
            <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input className="input pl-10" placeholder="Buscar productos" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar productos" />
          </label>
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0" role="tablist">
            {[{ id: '', nombre: 'Todo' }, ...data.categorias].map((k) => (
              <button key={k.id} role="tab" aria-selected={cat === String(k.id)} onClick={() => setCat(String(k.id))}
                className={`min-h-[40px] shrink-0 rounded-xl px-4 text-sm font-medium transition-colors duration-150 ${cat === String(k.id) ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{k.nombre}</button>
            ))}
          </div>
        </div>

        <ul className="mt-5 grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {list.map((p) => {
            const n = cart[p.id] || 0;
            const max = p.stock ?? 9999;
            return (
              <li key={p.id}>
                <CatalogCard product={p} selected={n > 0}>
                  {n > 0
                    ? <QtyStepper value={n} max={max} onChange={(v) => setCart({ ...cart, [p.id]: v })} label={`Cantidad ${p.nombre}`} />
                    : <button className="btn-primary w-full" disabled={!p.disponible} onClick={() => setCart({ ...cart, [p.id]: 1 })}>{p.disponible ? 'Añadir al pedido' : 'Sin stock'}</button>}
                </CatalogCard>
              </li>
            );
          })}
        </ul>
        {!list.length && <p className="py-16 text-center text-slate-400">No hay productos para tu búsqueda.</p>}
      </main>

      {count > 0 && !cartOpen && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-ink-900/95 p-3 backdrop-blur sm:hidden">
          <button className="btn-primary btn-xl w-full" onClick={() => setCartOpen(true)}>Ver pedido · {fmtNum(count)} u.{c.mostrar_precios ? ` · ${fmtMoney(total)}` : ''}</button>
        </div>
      )}
      {cartOpen && (
        <CartModal slug={slug} catalogo={c} items={items} total={total} isClient={user?.rol === 'CLIENTE'}
          setQty={(id, v) => setCart({ ...cart, [id]: v })} onClose={() => setCartOpen(false)} onSent={() => setCart({})} />
      )}
    </div>
  );
}

function CartModal({ slug, catalogo: c, items, total, isClient, setQty, onClose, onSent }) {
  const canales = [
    c.whatsapp && { key: 'WHATSAPP', label: 'WhatsApp' },
    c.email && { key: 'EMAIL', label: 'Email' },
    { key: 'FORMULARIO', label: 'Formulario' },
  ].filter(Boolean);
  const [canal, setCanal] = useState(canales[0].key);
  const [f, setF] = useState({ nombre: '', telefono: '', email: '', mensaje: '', website: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [done, setDone] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    // La ventana de WhatsApp se abre en el gesto del usuario (si no, el navegador la bloquea) y se redirige al recibir el enlace
    const win = canal === 'WHATSAPP' ? window.open('about:blank', '_blank') : null;
    try {
      const { data } = await api.post(`/public/catalog/${slug}/requests`, { canal, ...f, items: items.map((i) => ({ product_id: i.p.id, cantidad: i.cantidad })) });
      if (data.whatsapp_url) { if (win) win.location.href = data.whatsapp_url; else window.location.href = data.whatsapp_url; }
      if (data.mailto_url) window.location.href = data.mailto_url;
      setDone(data); onSent();
    } catch (e2) { win?.close(); setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title="Tu pedido">
      {done ? (
        <div className="space-y-3 text-center">
          <Icon name="check" className="mx-auto h-10 w-10 text-emerald-400" />
          <p className="text-lg font-semibold text-white">¡Pedido enviado! N.º {done.id}</p>
          <p className="text-sm text-slate-400">
            {canal === 'WHATSAPP' ? 'Se abrió WhatsApp con el detalle: solo tenés que enviarlo.'
              : canal === 'EMAIL' && !done.email_enviado ? 'Se abrió tu correo con el detalle para que lo envíes.'
                : 'Te contactaremos a la brevedad.'}
          </p>
          <button className="btn-primary w-full" onClick={onClose}>Seguir viendo el catálogo</button>
        </div>
      ) : !items.length ? <p className="py-8 text-center text-slate-400">Todavía no agregaste productos.</p> : (
        <form onSubmit={submit} className="space-y-4">
          <ul className="space-y-2">
            {items.map(({ p, cantidad }) => (
              <li key={p.id} className="flex items-center gap-3">
                <SafeImage src={p.imagen?.thumb} className="h-12 w-12 shrink-0 rounded-lg bg-white object-cover object-center" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{p.nombre}</p>
                  {p.precio !== null && <p className="num text-xs text-slate-500">{fmtMoney(p.precio)} c/u</p>}
                </div>
                <div className="w-36 shrink-0"><QtyStepper value={cantidad} max={p.stock ?? 9999} onChange={(v) => setQty(p.id, v)} label={`Cantidad ${p.nombre}`} /></div>
              </li>
            ))}
          </ul>
          {c.mostrar_precios && <p className="num flex justify-between border-t border-white/[0.07] pt-3 text-lg font-semibold text-white"><span>Total estimado</span><span>{fmtMoney(total)}</span></p>}

          {isClient && (
            <p className="rounded-xl bg-brand-400/10 px-3 py-2 text-sm text-brand-200">¿Sos cliente registrado? <Link to="/shop" className="font-semibold underline">Hacé un pedido interno</Link> con tus precios de canal.</p>
          )}
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Enviar por">
            {canales.map((k) => (
              <button key={k.key} type="button" role="radio" aria-checked={canal === k.key} onClick={() => setCanal(k.key)}
                className={`min-h-[44px] rounded-xl text-sm font-medium transition-colors duration-150 ${canal === k.key ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{k.label}</button>
            ))}
          </div>
          <Field label="Nombre"><input className="input" required minLength={2} autoComplete="name" value={f.nombre} onChange={set('nombre')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Teléfono"><input className="input" type="tel" autoComplete="tel" required={canal === 'WHATSAPP' || !f.email} value={f.telefono} onChange={set('telefono')} /></Field>
            <Field label="Email"><input className="input" type="email" autoComplete="email" required={canal === 'EMAIL' && !f.telefono} value={f.email} onChange={set('email')} /></Field>
          </div>
          <Field label="Comentario (opcional)"><input className="input" value={f.mensaje} onChange={set('mensaje')} maxLength={500} /></Field>
          {/* Campo trampa anti-bots: invisible para personas */}
          <input type="text" name="website" tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} className="absolute -left-[9999px] h-px w-px opacity-0" aria-hidden="true" />
          <ErrorBox error={err} />
          <button className="btn-primary btn-xl w-full" disabled={busy}>{busy ? <Spinner /> : `Enviar por ${canales.find((k) => k.key === canal).label}`}</button>
        </form>
      )}
    </Modal>
  );
}
