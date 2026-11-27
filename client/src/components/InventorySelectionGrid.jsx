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
 */
export default function InventorySelectionGrid({ products, value, onChange, destino, stockLabel = 'Stock actual', rowAction }) {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(null);
  const [qty, setQty] = useState('1');
  const [msg, setMsg] = useState(null);
  const qtyRef = useRef(null);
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

  const pick = (p) => { setPicked(p); setQty('1'); setMsg(null); setTimeout(() => qtyRef.current?.select(), 0); };
  const add = () => {
    if (!picked) return;
    const n = (value[picked.product_id] || 0) + Number(qty);
    const err = check(picked, n);
    if (err) { setMsg(err); return; }
    onChange({ ...value, [picked.product_id]: n });
    setMsg(value[picked.product_id] ? `${picked.nombre_producto}: cantidad actualizada a ${fmtNum(n)}` : null);
    setPicked(null); setSearch(''); setQty('1');
  };
  const setLine = (p, raw) => {
    const n = Math.floor(Number(raw));
    const err = check(p, n);
    setMsg(err);
    if (!err) onChange({ ...value, [p.product_id]: n });
  };
  const remove = (id) => { const next = { ...value }; delete next[id]; onChange(next); setMsg(null); };

  return (
    <div className="space-y-4">
      {/* 1-3: search, choose, quantity, add */}
      <div className="rounded-2xl border border-white/[0.07] p-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative flex-1">
            <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input className="input pl-10" placeholder="Buscar producto por nombre o código" value={picked ? `${picked.nombre_producto} · ${picked.sku}` : search}
              onChange={(e) => { setPicked(null); setSearch(e.target.value); setMsg(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!picked && results.length) pick(results[0]); } }}
              aria-label="Buscar producto" />
          </label>
          <input ref={qtyRef} type="number" min="1" inputMode="numeric" className="input num sm:w-28" value={qty} disabled={!picked}
            onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} aria-label="Cantidad" />
          <button type="button" className="btn-primary" disabled={!picked} onClick={add}><Icon name="plus" />Agregar</button>
        </div>
        {picked && rowAction && <div className="mt-2">{rowAction(picked)}</div>}
        {!picked && results.length > 0 && (
          <ul className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-white/[0.07]" role="listbox">
            {results.map((p) => (
              <li key={p.product_id}>
                <button type="button" role="option" aria-selected="false" onClick={() => pick(p)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-white/[0.05]">
                  <span className="min-w-0">
                    <span className="text-white">{p.nombre_producto}</span> <span className="num text-xs text-slate-500">{p.sku} · {p.unidad_medida}</span>
                    {p.hint && <span className="block text-xs text-slate-500">{p.hint}</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    {p.badge}
                    <span className="num text-xs text-slate-300">{stockLabel}: {fmtNum(p.stock)}</span>
                    {p.precio != null && <span className="num text-xs text-slate-400">{fmtMoney(p.precio)}</span>}
                    {value[p.product_id] ? <span className="text-xs text-brand-300">en la grilla: {fmtNum(value[p.product_id])}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!picked && search.trim() && !results.length && <p className="mt-2 text-xs text-slate-500">Sin coincidencias (se busca desde 3 letras por palabra).</p>}
        {msg && <p className="mt-2 text-xs text-amber-300" role="status">{msg}</p>}
      </div>

      {/* 4: confirmation grid */}
      {lines.length === 0 ? <Empty icon="box" title="Grilla vacía">Agregá productos para armar la operación. No se guarda nada hasta confirmar.</Empty> : (
        <div className="table-wrap max-h-[40vh] overflow-y-auto">
          <table className="tbl">
            <thead><tr><th>Producto</th><th>Código</th><th className="text-right">{stockLabel}</th><th className="w-32 text-right">Cantidad</th><th>Destino</th><th className="text-right">Acciones</th></tr></thead>
            <tbody>
              {lines.map(({ p, q }) => (
                <tr key={p.product_id}>
                  <td><span className="font-medium text-white">{p.nombre_producto}</span>{p.hint && <span className="block text-xs text-slate-500">{p.hint}</span>}</td>
                  <td className="num text-slate-400">{p.sku}</td>
                  <td className={`num text-right ${p.max !== undefined && q > p.max ? 'text-rose-300' : 'text-slate-300'}`}>{fmtNum(p.stock)} <span className="text-xs text-slate-500">{p.unidad_medida}</span></td>
                  <td className="text-right">
                    <input type="number" min="1" max={p.max} inputMode="numeric" className="input num ml-auto h-10 w-24 text-right" defaultValue={q} key={q}
                      onBlur={(e) => { if (Number(e.target.value) !== q) setLine(p, e.target.value); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                      aria-label={`Cantidad ${p.nombre_producto}`} />
                  </td>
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
      )}
    </div>
  );
}
