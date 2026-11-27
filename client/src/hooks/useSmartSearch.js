import { useEffect, useMemo, useState } from 'react';
import { tokenize } from '../utils/search';

/**
 * Smart search state for an input.
 *
 *   const s = useSmartSearch();               // <input value={s.text} onChange={s.onChange} />
 *   useApi('/inventory/stock', { params: { q: s.query || undefined } })   // backend
 *   smartFilter(list, s.tokens, getFields)                                  // in memory
 *
 * - `query` / `tokens` only change when the set of valid tokens changes (≥ 3 characters):
 *   "bak" → "bak c" → "bak ca" do not trigger new requests; "bak car" does.
 * - Debounced (default 250 ms): the request only goes out when the user pauses typing.
 * - Combined with useApi, which cancels the previous request when a new one starts (AbortController).
 */
export function useSmartSearch({ delay = 250, initial = '' } = {}) {
  const [text, setText] = useState(initial);
  const key = useMemo(() => tokenize(text).join(' '), [text]);
  const [query, setQuery] = useState(key);

  useEffect(() => {
    if (key === query) return undefined;
    if (!delay) { setQuery(key); return undefined; }
    const t = setTimeout(() => setQuery(key), delay);
    return () => clearTimeout(t);
  }, [key, query, delay]);

  const tokens = useMemo(() => (query ? query.split(' ') : []), [query]);
  return {
    text,
    setText,
    onChange: (e) => setText(e.target.value),
    clear: () => setText(''),
    query,
    tokens,
    active: tokens.length > 0,
    /** True while the user typed something that has not been applied yet. */
    pending: key !== query,
  };
}
