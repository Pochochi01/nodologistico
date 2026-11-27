import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../services/api';
import CatalogCard from '../../components/CatalogCard';
import { Loading } from '../../components/ui';

/**
 * Revista digital navegable /c/:slug/revista (mismas cards que el catálogo) + descarga PDF.
 * Acepta las mismas opciones que el PDF: ?portada=0 &destacados=0 &banners=0 &categorias=1,2
 */
export default function Magazine() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { api.get(`/public/catalog/${slug}`).then((r) => { setData(r.data); document.title = `${r.data.catalogo.titulo} · Revista`; }).catch(setError); }, [slug]);

  const opts = {
    portada: params.get('portada') !== '0', destacados: params.get('destacados') !== '0', banners: params.get('banners') !== '0',
    categorias: params.get('categorias') ? params.get('categorias').split(',').map(Number) : null,
  };
  const sections = useMemo(() => {
    if (!data) return [];
    const out = [];
    if (opts.destacados) { const d = data.productos.filter((p) => p.destacado); if (d.length) out.push({ id: 'destacados', titulo: 'Destacados', productos: d }); }
    for (const c of data.categorias.filter((k) => !opts.categorias || opts.categorias.includes(k.id))) {
      const ps = data.productos.filter((p) => p.category_id === c.id);
      if (ps.length) out.push({ id: c.slug, titulo: c.nombre, productos: ps });
    }
    if (!opts.categorias) { const sin = data.productos.filter((p) => !p.category_id); if (sin.length) out.push({ id: 'otros', titulo: 'Otros productos', productos: sin }); }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, params]);

  if (error) return <p className="px-4 py-24 text-center text-slate-400">Revista no disponible.</p>;
  if (!data) return <Loading />;
  const c = data.catalogo;
  const pdfUrl = `/api/public/catalog/${slug}/revista.pdf?${new URLSearchParams({ ...Object.fromEntries(params), descargar: '1' })}`;

  return (
    <div className="min-h-dvh">
      <nav className="sticky top-0 z-20 border-b border-white/[0.06] bg-ink-950/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-2 overflow-x-auto px-4 py-2 sm:px-6">
          <Link to={`/c/${slug}`} className="btn-ghost min-h-[40px] shrink-0">← Catálogo</Link>
          {sections.map((s) => <a key={s.id} href={`#${s.id}`} className="shrink-0 rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-white/5">{s.titulo}</a>)}
          <a href={pdfUrl} className="btn-primary ml-auto min-h-[40px] shrink-0">Descargar catálogo PDF</a>
        </div>
      </nav>

      {opts.portada && (
        <section className="relative overflow-hidden border-b border-white/[0.06]">
          {opts.banners && data.banners[0] && <img src={data.banners[0].url} alt="" className="absolute inset-0 h-full w-full object-cover opacity-30" />}
          <div className="absolute inset-0 bg-gradient-to-b from-ink-950/30 to-ink-950" />
          <div className="relative mx-auto flex min-h-[60vh] max-w-6xl flex-col items-center justify-center px-4 py-20 text-center">
            {c.logo && <img src={c.logo.url} alt="" className="mb-6 h-24 w-24 rounded-2xl bg-white object-contain p-2" />}
            <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-6xl">{c.titulo}</h1>
            {c.subtitulo && <p className="mt-4 max-w-xl text-lg text-slate-300">{c.subtitulo}</p>}
            <p className="mt-6 text-sm text-slate-500">Precios vigentes al {new Date().toLocaleDateString('es-AR')}. Sujetos a disponibilidad.</p>
          </div>
        </section>
      )}

      <main className="mx-auto max-w-6xl px-4 sm:px-6">
        {sections.map((s) => (
          <section key={s.id} id={s.id} className="scroll-mt-16 py-10">
            <h2 className="border-b-2 border-brand-500 pb-2 text-2xl font-bold tracking-tight text-white">{s.titulo}</h2>
            <ul className="mt-6 grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3">
              {s.productos.map((p) => <li key={p.id}><CatalogCard product={p} /></li>)}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
