import { useEffect, useId, useRef, useState } from 'react';
import { useApi } from '../hooks/useApi';
import { useSmartSearch } from '../hooks/useSmartSearch';
import Icon from './Icon';
import { Spinner } from './ui';

/**
 * Selector de cliente mayorista (usuarios CLIENTE activos) para "Cargar pedido". Autocomplete accesible (combobox).
 *  - Al abrir el formulario ya lista los clientes activos (primera página alfabética) sin escribir nada.
 *  - Búsqueda en el servidor por nombre, apellido, razón social, CUIT/documento, teléfono o email
 *    (GET /clients/lookup): tokens en cualquier orden, sin acentos; debounce y la consulta anterior se cancela
 *    (useSmartSearch + useApi), así no hay pedidos duplicados mientras se escribe.
 *  - Teclado: ↑ ↓ para moverse, Enter para elegir, Esc para cerrar.
 *  - La lista va en el flujo del formulario (no flotante): dentro del modal tipo hoja del celular un desplegable
 *    absoluto queda recortado por la altura de la hoja.
 * onSelect(cliente | null) — el cliente trae id, razon_social, canal (sales_channel_id) y datos de contacto.
 */
export const clientName = (c) => [c.nombre, c.apellido].filter(Boolean).join(' ');

export default function WholesaleClientPicker({ value, onSelect, autoFocus = true }) {
  const search = useSmartSearch({ delay: 200 });
  const { data, loading, error } = useApi('/clients/lookup', { params: { q: search.query || undefined } });
  const [open, setOpen] = useState(true); // the active customers are listed as soon as the form opens
  const [active, setActive] = useState(0);
  const listId = useId();
  // No autofocus on touch screens: the keyboard would cover the list of customers the sheet just opened
  const [focus] = useState(() => autoFocus && !(window.matchMedia?.('(pointer: coarse)').matches));
  const box = useRef(null);
  const items = data?.items || [];

  useEffect(() => { setActive(0); }, [data]);
  useEffect(() => {
    const out = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', out);
    return () => document.removeEventListener('pointerdown', out);
  }, []);

  const pick = (c) => { onSelect(c); search.clear(); setOpen(false); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && open && items[active]) { e.preventDefault(); pick(items[active]); }
    else if (e.key === 'Escape') setOpen(false);
  };

  if (value) {
    return (
      <div className="flex items-start justify-between gap-3 rounded-xl border border-brand-400/30 bg-brand-400/[0.06] px-4 py-3">
        <div className="min-w-0">
          <p className="truncate font-medium text-white">{value.razon_social}</p>
          <p className="truncate text-xs text-slate-400">{clientName(value)} · {value.canal_nombre}</p>
          <p className="num truncate text-xs text-slate-500">{[value.cuit && `CUIT ${value.cuit}`, value.telefono, value.direccion].filter(Boolean).join(' · ') || 'Sin datos de contacto'}</p>
        </div>
        <button type="button" className="shrink-0 rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" onClick={() => onSelect(null)} aria-label="Cambiar de cliente"><Icon name="x" /></button>
      </div>
    );
  }

  const busy = loading || search.pending;
  return (
    <div className="relative" ref={box}>
      <Icon name="search" className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-500" />
      <input className="input pl-10 pr-10" autoFocus={focus} autoComplete="off" role="combobox" aria-expanded={open} aria-controls={listId}
        aria-autocomplete="list" aria-activedescendant={open && items[active] ? `${listId}-${items[active].id}` : undefined}
        placeholder="Nombre, razón social, CUIT/DNI o teléfono" value={search.text}
        onChange={(e) => { search.onChange(e); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} aria-label="Buscar cliente" />
      {busy && <Spinner className="absolute right-3.5 top-3.5 h-4 w-4 text-slate-500" />}
      {open && (
        <ul id={listId} role="listbox" className="mt-1 max-h-[min(20rem,45dvh)] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-ink-850 p-1">
          {error && <li className="px-3 py-2 text-sm text-rose-300">No se pudieron cargar los clientes</li>}
          {!error && !busy && !items.length && <li className="px-3 py-2 text-sm text-slate-400">{search.query ? 'Sin resultados para la búsqueda' : 'No hay clientes mayoristas activos'}</li>}
          {items.map((c, i) => (
            <li key={c.id} id={`${listId}-${c.id}`} role="option" aria-selected={i === active}>
              <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => pick(c)} onMouseEnter={() => setActive(i)}
                className={`flex min-h-[52px] w-full flex-col justify-center rounded-lg px-3 py-1.5 text-left ${i === active ? 'bg-white/[0.06]' : ''}`}>
                <span className="block w-full truncate text-sm text-white">{c.razon_social} <span className="text-xs text-slate-500">· {c.canal_nombre}</span></span>
                <span className="num block w-full truncate text-xs text-slate-500">
                  {[clientName(c), c.telefono, c.direccion].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
          {data?.mas && <li className="px-3 py-2 text-xs text-slate-500">Hay más clientes: escribí para refinar la búsqueda.</li>}
        </ul>
      )}
    </div>
  );
}
