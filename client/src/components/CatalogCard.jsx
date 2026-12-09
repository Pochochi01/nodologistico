import { fmtMoney, fmtNum } from '../utils/format';

/**
 * Card de producto ÚNICA para: catálogo público, revista web y catálogo del cliente B2B (OrderBuilder).
 * `product`: { nombre | nombre_producto, descripcion, precio, stock?, imagen: {url, thumb}, destacado, categoria, sku }
 * `children`: zona de acción (botón "Añadir al pedido" o selector de cantidad).
 */
export default function CatalogCard({ product: p, priceNode, children, selected = false, compact = false }) {
  const nombre = p.nombre || p.nombre_producto;
  const sinStock = p.stock !== null && p.stock !== undefined && p.stock <= 0;
  return (
    <article className={`group flex h-full flex-col overflow-hidden rounded-2xl border bg-ink-900/80 transition-[border-color] duration-150 ${selected ? 'border-brand-400/50' : 'border-white/[0.07]'}`}>
      <div className={`relative overflow-hidden bg-white ${compact ? 'aspect-[4/3]' : 'aspect-square'}`}>
        {p.imagen ? (
          <img src={p.imagen.thumb} srcSet={`${p.imagen.thumb} 400w, ${p.imagen.url} 1200w`} sizes="(min-width: 1024px) 25vw, (min-width: 640px) 45vw, 90vw"
            alt={nombre} loading="lazy" decoding="async" width="480" height="480" className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-[1.03]" />
        ) : <div className="grid h-full place-items-center text-sm text-slate-400">Sin imagen</div>}
        {p.destacado && <span className="absolute left-3 top-3 rounded-full bg-ink-950/80 px-2.5 py-1 text-[11px] font-semibold text-brand-300 backdrop-blur">Destacado</span>}
        {sinStock && <span className="absolute right-3 top-3 rounded-full bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow">Sin stock</span>}
      </div>
      <div className="flex flex-1 flex-col p-4">
        {p.categoria && <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">{p.categoria}</p>}
        <h3 className="mt-0.5 font-semibold leading-snug text-white">{nombre}</h3>
        {p.descripcion && <p className={`mt-1 text-sm text-slate-400 ${compact ? 'line-clamp-2' : 'line-clamp-3'}`}>{p.descripcion}</p>}
        <div className="mt-auto flex items-end justify-between gap-3 pt-3">
          <div>
            {priceNode ?? (p.precio !== null && p.precio !== undefined && <p className="num text-lg font-semibold text-white">{fmtMoney(p.precio)}</p>)}
            {p.stock !== null && p.stock !== undefined && (
              <p className={`text-xs ${p.stock > 0 ? 'text-slate-500' : 'text-rose-300'}`}>{p.stock > 0 ? `${fmtNum(p.stock)} disponibles` : 'Sin stock'}</p>
            )}
          </div>
          {p.sku && <p className="num text-[11px] text-slate-600">{p.sku}</p>}
        </div>
        {children && <div className="mt-3">{children}</div>}
      </div>
    </article>
  );
}
