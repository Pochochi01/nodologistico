import { useMemo, useRef, useState } from 'react';
import Icon from './Icon';
import { Empty } from './ui';
import { fmtMoney, fmtNum } from '../utils/format';
import { smartFilter } from '../utils/search';

const MAX_RESULTS = 30;

/**
 * Temporary load grid ("cart") for inventory operations: orders, replenishments and future transfers.
 * Nothing is persisted here: the parent confirms with the lines (`value`) when the user presses "Confirm".
 *
 * Flow: search product → choose → quantity → "Agregar" (or Enter) → the line goes to the grid, where it can be
 * edited or removed. Adding a product that is already in the grid ADDS to its quantity (same as the POS cart).
 *
 * Props
 *  products    [{ product_id, nombre_producto, sku, unidad_medida, stock, max?, precio?, hint?, badge? }]
 *              stock = "Stock actual" column; max = limit per line (undefined = no limit in the client; the
 *              server always validates); hint/badge = secondary info (e.g. PV stock, availability indicator).
 *  value       { [product_id]: cantidad }        onChange(next)
 *  destino     destination text (column "Destino")
 *  stockLabel  header of the stock column (e.g. "Stock depósito")
 *  rowAction   optional (p) => node: extra action per line (e.g. "Consultar stock depósito")
 *
 * Mobile (operator mode): the search panel is sticky at the top of the scroll container with its own results
 * list (independent scroll); each result has +1 / +5 / +10 that add directly WITHOUT closing the keyboard
 * (pointerdown keeps the focus on the search, which is cleared for the next product). Below md the grid lines
 * are compact cards (name, code, stock, quantity stepper, remove) with no horizontal scroll.
 */
export const QUICK_QTY = [1, 5, 10];

/** Totals of a selection, for summary bars outside the grid: { productos, unidades, importe, conPrecio }. */
export function selectionTotals(products, value) {
  const byId = new Map((products || []).map((p) => [p.product_id, p]));
  return Object.entries(value).reduce((a, [id, q]) => {
    const p = byId.get(Number(id));
    if (!p || !(q > 0)) return a;
    return { productos: a.productos + 1, unidades: a.unidades + q, importe: a.importe + (p.precio != null ? p.precio * q : 0), conPrecio: a.conPrecio || p.precio != null };
  }, { productos: 0, unidades: 0, importe: 0, conPrecio: false });
}

/** Keeps the focus (and so the virtual keyboard) where it is when tapping a control. */
export const keepFocus = (e) => e.preventDefault();

export default function InventorySelectionGrid({ products, value, onChange, destino, stockLabel = 'Stock actual', rowAction }) {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(null);
  const [qty, setQty] = useState('1');
  const [msg, setMsg] = useState(null);
  const qtyRef = useRef(null);
  const searchRef = useRef(null);
  const panelRef = useRef(null);
  const byId = useMemo(() => new Map((products || []).map((p) => [p.product_id, p])), [products]);
  const results = useMemo(() => (search.trim() ? smartFilter(products, search, (p) => [p.nombre_producto, p.sku]).slice(0, MAX_RESULTS) : []), [products, search]);
  const lines = Object.entries(value).map(([id, q]) => ({ p: byId.get(Number(id)), q })).filter((l) => l.p);
  const totals = lines.reduce((a, l) => ({ unidades: a.unidades + l.q, importe: a.importe + (l.p.precio != null ? l.p.precio * l.q : 0) }), { unidades: 0, importe: 0 });
  const conPrecio = lines.some((l) => l.p.precio != null);

  /** Validates a quantity for a product: integer ≥ 1 and ≤ max. Returns the error message or null. */
  const check = (p, n) => {
    if (!Number.isInteger(n) || n < 1) return 'La cantidad debe ser un entero mayor a 0';
    if (p.max !== undefined && n > p.max) return `${p.nombre_producto}: máximo ${fmtNum(p.max)} (${p.max ? 'stock disponible' : 'sin stock disponible'})`;
    return null;
  };

  /** Back to the search for the next product (same flow on desktop and on the phone). */
  const nextSearch = () => { setPicked(null); setSearch(''); setQty('1'); searchRef.current?.focus(); };
  const pick = (p) => { setPicked(p); setQty('1'); setMsg(null); setTimeout(() => qtyRef.current?.select(), 0); };
  /** Adds k units of p to the grid (sums if it is already there). Returns false if the quantity is invalid. */
  const addQty = (p, k) => {
    const n = (value[p.product_id] || 0) + k;
    const err = check(p, n);
    if (err) { setMsg({ tone: 'warn', text: err }); return false; }
    onChange({ ...value, [p.product_id]: n });
    setMsg({ tone: 'ok', text: `${p.nombre_producto}: ${value[p.product_id] ? `cantidad actualizada a ${fmtNum(n)}` : `${fmtNum(n)} agregada${n === 1 ? '' : 's'}`}` });
    return true;
  };
  const add = () => { if (picked && addQty(picked, Number(qty))) nextSearch(); };
  const quickAdd = (p, k) => { if (addQty(p, k)) nextSearch(); };
  const setLine = (p, raw) => {
    const n = Math.floor(Number(raw));
    const err = check(p, n);
    setMsg(err ? { tone: 'warn', text: err } : null);
    if (!err) onChange({ ...value, [p.product_id]: n });
  };
  const remove = (id) => { const next = { ...value }; delete next[id]; onChange(next); setMsg(null); };

  const fits = (p, k) => p.max === undefined || (value[p.product_id] || 0) + k <= p.max;
  const qtyInput = (p, q, cls) => (
    <input type="number" min="1" max={p.max} inputMode="numeric" enterKeyHint="done" className={`input num ${cls}`} defaultValue={q} key={q}
      onBlur={(e) => { if (Number(e.target.value) !== q) setLine(p, e.target.value); }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
      aria-label={`Cantidad ${p.nombre_producto}`} />
  );

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* 1-3: search, choose, quantity, add. Sticky at the top of the scroll container (modal body) on phones */}
      <div ref={panelRef} className="sticky top-0 z-10 -mx-4 bg-ink-900 px-4 pb-2 pt-1 sm:static sm:mx-0 sm:rounded-2xl sm:border sm:border-white/[0.07] sm:p-3">
        <div className="flex flex-wrap gap-2 sm:flex-nowrap">
          <label className="relative min-w-0 flex-1 basis-full sm:basis-auto">
            <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input ref={searchRef} enterKeyHint="search" autoComplete="off" className="input pl-10 pr-10" placeholder="Buscar producto por nombre o código"
              value={picked ? `${picked.nombre_producto} · ${picked.sku}` : search}
              onChange={(e) => { setPicked(null); setSearch(e.target.value); setMsg(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!picked && results.length) pick(results[0]); } }}
              // Phone: bring the search to the top of the scroll container so results + lines fit above the keyboard
              onFocus={() => { if (window.matchMedia('(max-width: 639px)').matches) setTimeout(() => panelRef.current?.scrollIntoView({ block: 'start' }), 300); }}
              aria-label="Buscar producto" />
            {(search || picked) && (
              <button type="button" onPointerDown={keepFocus} onClick={nextSearch} className="absolute right-1 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-500 hover:text-white" aria-label="Limpiar búsqueda">
                <Icon name="x" className="h-4 w-4" />
              </button>
            )}
          </label>
          {/* Phone: quantity + Agregar appear only after choosing a product (saves a row while searching) */}
          <input ref={qtyRef} type="number" min="1" inputMode="numeric" enterKeyHint="done" className={`input num min-w-0 flex-1 sm:w-28 sm:flex-none ${picked ? '' : 'hidden sm:block'}`} value={qty} disabled={!picked}
            onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} aria-label="Cantidad" />
          <button type="button" className={`btn-primary ${picked ? 'flex-1 sm:flex-none' : 'hidden sm:inline-flex'}`} disabled={!picked} onClick={add}><Icon name="plus" />Agregar</button>
        </div>
        {picked && rowAction && <div className="mt-2">{rowAction(picked)}</div>}
        {!picked && results.length > 0 && (
          <ul className="scroll-area mt-2 max-h-[calc(var(--vvh)*0.34)] divide-y divide-white/[0.05] rounded-xl border border-white/[0.07] sm:max-h-64" role="listbox" aria-label="Resultados">
            {results.map((p) => (
              <li key={p.product_id} className="flex items-center gap-2 pr-2 hover:bg-white/[0.04]">
                <button type="button" role="option" aria-selected="false" onClick={() => pick(p)} title="Elegir y escribir la cantidad"
                  className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 pl-3 text-left text-sm">
                  <span className="min-w-0">
                    <span className="text-white">{p.nombre_producto}</span> <span className="num text-xs text-slate-500">{p.sku} · {p.unidad_medida}</span>
                    {p.hint && <span className="hidden text-xs text-slate-500 sm:block">{p.hint}</span>}
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="hidden sm:inline">{p.badge}</span>
                    <span className="num text-xs text-slate-300">{stockLabel}: {fmtNum(p.stock)}</span>
                    {p.precio != null && <span className="num text-xs text-slate-400">{fmtMoney(p.precio)}</span>}
                    {value[p.product_id] ? <span className="text-xs text-brand-300">en la grilla: {fmtNum(value[p.product_id])}</span> : null}
                  </span>
                </button>
                <span className="flex shrink-0 gap-1">
                  {QUICK_QTY.map((k) => (
                    <button key={k} type="button" className={`chip-qty ${k === 10 ? 'hidden min-[380px]:inline-flex' : ''}`} disabled={!fits(p, k)}
                      onPointerDown={keepFocus} onClick={() => quickAdd(p, k)} aria-label={`Agregar ${k} de ${p.nombre_producto}`}>+{k}</button>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
        {!picked && search.trim() && !results.length && <p className="mt-2 text-xs text-slate-500">Sin coincidencias (se busca desde 3 letras por palabra).</p>}
        {msg && <p className={`mt-2 truncate text-xs ${msg.tone === 'ok' ? 'text-brand-300' : 'text-amber-300'}`} role="status">{msg.tone === 'ok' ? '✓ ' : ''}{msg.text}</p>}
      </div>

      {/* 4: confirmation grid */}
      {lines.length === 0 ? <Empty icon="box" title="Grilla vacía">Agregá productos para armar la operación. No se guarda nada hasta confirmar.</Empty> : (
        <>
          {/* Phone / small tablet: compact cards, no horizontal scroll */}
          <ul className="space-y-1.5 md:hidden" aria-label="Productos agregados">
            {lines.map(({ p, q }) => {
              const over = p.max !== undefined && q > p.max;
              return (
                <li key={p.product_id} className={`rounded-xl px-3 py-2 ${over ? 'bg-rose-500/10' : 'bg-white/[0.03]'}`}>
                  <div className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-white">{p.nombre_producto}</p>
                      <p className={`num truncate text-xs ${over ? 'text-rose-300' : 'text-slate-500'}`}>{p.sku} · {fmtNum(p.stock)} disp.</p>
                    </div>
                    <button type="button" className="btn-ghost h-10 w-10 shrink-0 p-0" disabled={q <= 1} onClick={() => setLine(p, q - 1)} aria-label={`Restar ${p.nombre_producto}`}><Icon name="minus" /></button>
                    {qtyInput(p, q, 'h-10 w-14 shrink-0 px-1 text-center')}
                    <button type="button" className="btn-ghost h-10 w-10 shrink-0 p-0" disabled={!fits(p, 1)} onClick={() => setLine(p, q + 1)} aria-label={`Sumar ${p.nombre_producto}`}><Icon name="plus" /></button>
                    <button type="button" className="-mr-1.5 shrink-0 rounded-lg p-2 text-slate-500 hover:bg-rose-500/10 hover:text-rose-300" onClick={() => remove(p.product_id)} aria-label={`Eliminar ${p.nombre_producto}`}><Icon name="x" /></button>
                  </div>
                  {/* extra action as a compact link (saves a full button row per card) */}
                  {rowAction && <div className="-mb-1 flex justify-start [&>button]:m-0 [&>button]:h-7 [&>button]:min-h-0 [&>button]:border-0 [&>button]:bg-transparent [&>button]:px-0 [&>button]:text-brand-400">{rowAction(p)}</div>}
                </li>
              );
            })}
            <li className="flex justify-between gap-3 px-1 pt-1 text-xs text-slate-400">
              <span className="min-w-0 truncate">{fmtNum(lines.length)} producto{lines.length === 1 ? '' : 's'} · {fmtNum(totals.unidades)} u.{destino ? ` → ${destino}` : ''}</span>
              {conPrecio && <span className="num shrink-0 text-slate-200">{fmtMoney(totals.importe)}</span>}
            </li>
          </ul>

          {/* Tablet / desktop: table */}
          <div className="table-wrap hidden max-h-[40vh] overflow-y-auto md:block">
            <table className="tbl">
              <thead><tr><th>Producto</th><th>Código</th><th className="text-right">{stockLabel}</th><th className="w-32 text-right">Cantidad</th><th>Destino</th><th className="text-right">Acciones</th></tr></thead>
              <tbody>
                {lines.map(({ p, q }) => (
                  <tr key={p.product_id}>
                    <td><span className="font-medium text-white">{p.nombre_producto}</span>{p.hint && <span className="block text-xs text-slate-500">{p.hint}</span>}</td>
                    <td className="num text-slate-400">{p.sku}</td>
                    <td className={`num text-right ${p.max !== undefined && q > p.max ? 'text-rose-300' : 'text-slate-300'}`}>{fmtNum(p.stock)} <span className="text-xs text-slate-500">{p.unidad_medida}</span></td>
                    <td className="text-right">{qtyInput(p, q, 'ml-auto h-10 w-24 text-right')}</td>
                    <td className="text-slate-400">{destino}</td>
                    <td className="whitespace-nowrap text-right">
                      {rowAction?.(p)}
                      <button type="button" className="rounded-lg p-2 text-slate-400 hover:bg-rose-500/10 hover:text-rose-300" onClick={() => remove(p.product_id)} aria-label={`Eliminar ${p.nombre_producto}`}><Icon name="x" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-white">
                  <td colSpan={3}>{fmtNum(lines.length)} producto{lines.length === 1 ? '' : 's'}</td>
                  <td className="num text-right">{fmtNum(totals.unidades)} u.</td>
                  <td colSpan={2} className="num text-right">{conPrecio ? fmtMoney(totals.importe) : ''}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
