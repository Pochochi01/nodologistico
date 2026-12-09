import { useEffect, useState } from 'react';
import { api } from '../services/api';
import Icon from './Icon';
import { Badge } from './ui';
import { fmtMoney } from '../utils/format';
import { useSmartSearch } from '../hooks/useSmartSearch';

/**
 * Buscador de clientes por DNI, nombre, teléfono o email (con saldo de cuenta corriente).
 * onSelect(cliente | null). Reutilizado en el POS y en Clientes.
 */
export default function CustomerPicker({ value, onSelect, autoFocus, onlyActive = false }) {
  const search = useSmartSearch({ delay: 200 });
  const { query } = search;
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);

  // Searches once there is a valid token (≥ 3 characters); cancels the previous request when typing continues
  useEffect(() => {
    if (!query) { setResults([]); setLoading(false); return undefined; }
    const c = new AbortController();
    setLoading(true);
    api.get('/customers', { params: { q: query, tipo: 'REGISTRADO', activo: onlyActive ? '1' : undefined }, signal: c.signal })
      .then((r) => setResults(r.data))
      .catch((e) => { if (!e.canceled) setResults([]); })
      .finally(() => { if (!c.signal.aborted) setLoading(false); });
    return () => c.abort();
  }, [query, onlyActive]);

  if (value) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-brand-400/30 bg-brand-400/[0.06] px-4 py-3">
        <div className="min-w-0">
          <p className="truncate font-medium text-white">{value.nombre}</p>
          <p className="num truncate text-xs text-slate-400">
            {value.dni ? `DNI ${value.dni}` : 'Ocasional'}{value.telefono ? ` · ${value.telefono}` : ''}
            {value.limite_credito !== null && value.limite_credito !== undefined && ` · saldo ${fmtMoney(value.saldo)} / límite ${fmtMoney(value.limite_credito)}`}
          </p>
        </div>
        <button type="button" className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white" onClick={() => onSelect(null)} aria-label="Quitar cliente"><Icon name="x" /></button>
      </div>
    );
  }

  return (
    <div className="relative">
      <Icon name="search" className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-500" />
      <input className="input pl-10" autoFocus={autoFocus} placeholder="DNI, nombre, teléfono o email" value={search.text} onChange={search.onChange} aria-label="Buscar cliente" />
      {search.text.trim() && (
        <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-xl border border-white/10 bg-ink-850 p-1 shadow-2xl" role="listbox">
          {!query && !search.pending && <li className="px-3 py-2 text-sm text-slate-400">Escribí al menos 3 caracteres</li>}
          {(loading || search.pending) && !results.length && <li className="px-3 py-2 text-sm text-slate-400">Buscando…</li>}
          {query && !loading && !search.pending && !results.length && <li className="px-3 py-2 text-sm text-slate-400">Sin resultados</li>}
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" role="option" aria-selected="false" onClick={() => { onSelect(c); search.clear(); }}
                className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-lg px-3 text-left hover:bg-white/[0.05]">
                <span className="min-w-0">
                  <span className="block truncate text-sm text-white">{c.nombre}</span>
                  <span className="num block truncate text-xs text-slate-500">DNI {c.dni}{c.telefono ? ` · ${c.telefono}` : ''}{c.email ? ` · ${c.email}` : ''}{c.direccion ? ` · ${c.direccion}` : ''}</span>
                </span>
                {Number(c.saldo) !== 0 && <Badge tone={c.saldo > 0 ? 'amber' : 'emerald'}>{fmtMoney(c.saldo)}</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
