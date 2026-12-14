import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { smartFilter } from '../utils/search';
import Icon from './Icon';
import { Spinner } from './ui';

const MAX_SHOWN = 50;

/**
 * Searchable select (combobox) over a list already loaded by the parent — providers, categories, locations.
 * Same interaction and look as WholesaleClientPicker, generic:
 *  - search with the system's smartFilter (tokens in any order, accents/case ignored, partial matches, ranked);
 *  - renders at most 50 results (fast with thousands of items; type to narrow);
 *  - keyboard ↑ ↓ Enter Esc; the list goes in the normal flow of the form (an absolute dropdown gets clipped inside
 *    the phone bottom-sheet modal) and closes when tapping outside;
 *  - optional "+ Crear …" action (onCreate(text)), shown only when the user is allowed to create.
 * Props: items, value (id), onChange(item | null), getLabel(item), getSub?(item), getFields(item) → texts searched.
 */
export default function SearchSelect({
  items, value, onChange, getLabel, getSub, getFields, label, placeholder = 'Buscar…', loading = false,
  createLabel, onCreate, emptyLabel = 'Sin resultados', clearable = true, invalid = false,
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef(null);
  const input = useRef(null);
  const selected = useMemo(() => (items || []).find((x) => String(x.id) === String(value)) || null, [items, value]);
  const results = useMemo(() => smartFilter(items || [], text, getFields), [items, text, getFields]);
  const shown = results.slice(0, MAX_SHOWN);
  const canCreate = Boolean(onCreate);
  // "+ Crear" goes last in the list (keyboard-reachable): index shown.length
  const total = shown.length + (canCreate ? 1 : 0);

  useEffect(() => { setActive(0); }, [text]);
  useEffect(() => {
    const out = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', out);
    return () => document.removeEventListener('pointerdown', out);
  }, []);

  const pick = (it) => { onChange(it); setText(''); setOpen(false); };
  const create = () => { setOpen(false); onCreate(text.trim()); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(total - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && open) {
      e.preventDefault(); // never submits the product form from the search box
      if (shown[active]) pick(shown[active]); else if (canCreate && active === shown.length) create();
    } else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
  };

  if (selected && !open) {
    return (
      <div className={`flex min-h-[48px] items-center justify-between gap-2 rounded-xl border px-3 py-2 ${invalid ? 'border-rose-400/50' : 'border-brand-400/30 bg-brand-400/[0.06]'}`}>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setOpen(true); setTimeout(() => input.current?.focus(), 0); }} aria-label={`${label}: ${getLabel(selected)}. Cambiar`}>
          <span className="block truncate text-sm font-medium text-white">{getLabel(selected)}</span>
          {getSub?.(selected) && <span className="num block truncate text-xs text-slate-400">{getSub(selected)}</span>}
        </button>
        {clearable && <button type="button" className="shrink-0 rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" onClick={() => onChange(null)} aria-label={`Quitar ${label}`}><Icon name="x" className="h-4 w-4" /></button>}
      </div>
    );
  }

  return (
    <div className="relative" ref={box}>
      <Icon name="search" className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-500" />
      <input ref={input} className={`input pl-10 pr-10 ${invalid ? 'border-rose-400/50' : ''}`} autoComplete="off" role="combobox" aria-expanded={open} aria-controls={listId}
        aria-autocomplete="list" aria-label={label} placeholder={placeholder} value={text} enterKeyHint="search"
        aria-activedescendant={open && active < total ? `${listId}-${active}` : undefined}
        onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={onKey} />
      {loading && <Spinner className="absolute right-3.5 top-3.5 h-4 w-4 text-slate-500" />}
      {open && (
        <ul id={listId} role="listbox" aria-label={label} className="mt-1 max-h-[min(18rem,40dvh)] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-ink-850 p-1">
          {!loading && !shown.length && <li className="px-3 py-2 text-sm text-slate-400">{text ? emptyLabel : 'No hay opciones cargadas'}</li>}
          {shown.map((it, i) => (
            <li key={it.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
              <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => pick(it)} onMouseEnter={() => setActive(i)}
                className={`flex min-h-[44px] w-full flex-col justify-center rounded-lg px-3 py-1.5 text-left ${i === active ? 'bg-white/[0.06]' : ''}`}>
                <span className="block w-full truncate text-sm text-white">{getLabel(it)}</span>
                {getSub?.(it) && <span className="num block w-full truncate text-xs text-slate-500">{getSub(it)}</span>}
              </button>
            </li>
          ))}
          {results.length > MAX_SHOWN && <li className="px-3 py-1.5 text-xs text-slate-500">{results.length - MAX_SHOWN} más: seguí escribiendo para acotar.</li>}
          {canCreate && (
            <li id={`${listId}-${shown.length}`} role="option" aria-selected={active === shown.length} className="mt-1 border-t border-white/[0.06] pt-1">
              <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={create} onMouseEnter={() => setActive(shown.length)}
                className={`flex min-h-[44px] w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium text-brand-300 ${active === shown.length ? 'bg-white/[0.06]' : ''}`}>
                <Icon name="plus" className="h-4 w-4 shrink-0" /><span className="truncate">{createLabel}{text.trim() ? ` «${text.trim()}»` : ''}</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
