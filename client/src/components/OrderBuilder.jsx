import { useEffect, useMemo, useState } from 'react';
import { api } from '../services/api';
import Icon from './Icon';
import { ErrorBox, QtyStepper, Spinner } from './ui';
import CatalogCard from './CatalogCard';
import { fmtMoney, fmtNum } from '../utils/format';
import { smartFilter } from '../utils/search';

/**
 * Selector de productos + carrito con cotización en servidor (precio de canal + descuento por volumen).
 * El total mostrado siempre proviene de /orders/quote, nunca se calcula en cliente.
 */
export default function OrderBuilder({ catalog, clienteId, onSubmitted, compact = false, origen }) {
  const [qty, setQty] = useState({});
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const items = useMemo(() => Object.entries(qty).filter(([, q]) => q > 0).map(([id, q]) => ({ product_id: Number(id), cantidad: q })), [qty]);
  const key = JSON.stringify(items);

  useEffect(() => {
    if (!items.length) { setQuote(null); return undefined; }
    setQuoting(true);
    const t = setTimeout(async () => {
      try {
        const { data } = await api.post('/orders/quote', { items, cliente_id: clienteId });
        setQuote(data); setErr(null);
      } catch (e) { setErr(e); } finally { setQuoting(false); }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, clienteId]);

  const setQ = (id, v, max) => setQty((s) => ({ ...s, [id]: Math.max(0, Math.min(max, Number.isFinite(v) ? Math.floor(v) : 0)) }));
  // Products without stock are listed (they can be quoted/requested later) with a "Sin stock" badge; filter by stock
  const list = useMemo(() => smartFilter(catalog, search, (p) => [p.nombre_producto, p.sku])
    .filter((p) => !stockFilter || (stockFilter === 'con' ? p.disponible > 0 : p.disponible <= 0)), [catalog, search, stockFilter]);
  const sinStock = useMemo(() => catalog.filter((p) => p.disponible <= 0).length, [catalog]);
  const quoteBy = Object.fromEntries((quote?.items || []).map((l) => [l.product_id, l]));

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post('/orders', { items, cliente_id: clienteId, ...(origen ? { origen } : {}) });
      setQty({});
      onSubmitted?.(data.id);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  return (
    <div className={`grid gap-6 ${compact ? '' : 'lg:grid-cols-[1fr_340px]'}`}>
      <div>
        {/* Sticky search: inside the modal (compact) at the top of its body; on the page below the mobile header */}
        <div className={compact
          ? 'sticky top-0 z-10 -mx-4 mb-3 bg-ink-900 px-4 py-2 sm:-mx-6 sm:px-6'
          : 'sticky z-10 -mx-4 mb-3 bg-ink-950/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:mb-4 lg:bg-transparent lg:p-0 lg:backdrop-blur-none'}
          style={compact ? undefined : { top: 'calc(3.5rem + env(safe-area-inset-top))' }}>
          <label className="relative block">
            <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input className="input pl-10" autoComplete="off" enterKeyHint="search" placeholder="Buscar por nombre o SKU" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar producto" />
          </label>
          <StockFilter value={stockFilter} onChange={setStockFilter} total={catalog.length} sin={sinStock} />
        </div>
        {!list.length && <p className="py-8 text-center text-sm text-slate-400">Sin productos para los filtros seleccionados.</p>}
        <ul className={`grid gap-3 ${compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3'}`}>
          {list.map((p) => {
            const q = qty[p.id] || 0;
            const desc = [...(p.descuentos || [])].sort((a, b) => a.cantidad_minima - b.cantidad_minima);
            const line = quoteBy[p.id];
            return (
              <li key={p.id}>
                <CatalogCard compact selected={q > 0} product={{ ...p, stock: p.disponible }}
                  priceNode={(
                    <>
                      <p className={`num text-lg font-semibold ${line && line.precioUnitario < line.precioLista ? 'text-brand-300' : 'text-white'}`}>{fmtMoney(line ? line.precioUnitario : p.precio)}</p>
                      {line && line.precioUnitario < line.precioLista && <p className="num text-xs text-slate-500 line-through">{fmtMoney(line.precioLista)}</p>}
                    </>
                  )}>
                  {desc.length > 0 && (
                    <p className="mb-2 text-xs text-slate-400">
                      {desc.map((d) => `${d.cantidad_minima}+ u: ${d.tipo === 'PORCENTAJE' ? `-${Number(d.valor)}%` : `-${fmtMoney(d.valor)}`}`).join(' · ')}
                    </p>
                  )}
                  <QtyStepper value={q} max={p.disponible} onChange={(v) => setQ(p.id, v, p.disponible)} label={`Cantidad ${p.nombre_producto}`} />
                </CatalogCard>
              </li>
            );
          })}
        </ul>
      </div>

      <aside className={compact ? '' : 'lg:sticky lg:top-6 lg:self-start'}>
        <div className="card p-5">
          <h3 className="font-semibold text-white">Resumen</h3>
          {!items.length ? <p className="mt-3 text-sm text-slate-400">Agregá productos para cotizar.</p> : (
            <ul className="mt-3 space-y-2 text-sm">
              {items.map((it) => {
                const p = catalog.find((c) => c.id === it.product_id);
                return (
                  <li key={it.product_id} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-300">{it.cantidad} × {p?.nombre_producto}</span>
                    <span className="num shrink-0 text-slate-400">{quoteBy[it.product_id] ? fmtMoney(quoteBy[it.product_id].subtotal) : '…'}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-4 flex items-center justify-between border-t border-white/[0.07] pt-4">
            <span className="text-slate-400">Total</span>
            <span className="num text-xl font-semibold text-white">{quoting ? <Spinner className="h-4 w-4" /> : fmtMoney(quote?.total)}</span>
          </div>
          <ErrorBox error={err} />
          <button className="btn-primary btn-xl mt-4 w-full" disabled={!items.length || busy || quoting || !quote} onClick={submit}>
            {busy ? <Spinner /> : 'Confirmar pedido'}
          </button>
        </div>
      </aside>
    </div>
  );
}

/** Todos / Con stock / Sin stock (with counts). Shared by the order forms. */
export function StockFilter({ value, onChange, total, sin }) {
  const opts = [['', 'Todos', total], ['con', 'Con stock', total - sin], ['sin', 'Sin stock', sin]];
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Filtrar por stock">
      {opts.map(([k, l, n]) => (
        <button key={k || 'all'} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
          className={`min-h-[36px] rounded-full border px-3 text-xs font-medium ${value === k
            ? (k === 'sin' ? 'border-rose-400/50 bg-rose-500/15 text-rose-200' : 'border-brand-400/50 bg-brand-400/15 text-brand-200')
            : 'border-white/10 text-slate-400 hover:text-white'}`}>
          {l} <span className="num opacity-70">{n}</span>
        </button>
      ))}
    </div>
  );
}
