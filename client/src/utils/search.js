/**
 * Smart search (client). Mirror of server/src/utils/search.js — same rules:
 * independent tokens (any order), minimum 3 characters per token, every token must match (AND),
 * ignoring case, accents, repeated spaces and simple special characters.
 * Used to filter lists that are already in memory (POS catalog, order picker, etc.).
 */

export const MIN_TOKEN = 3;
export const MAX_TOKENS = 8;
const MAX_TOKEN_LEN = 40;

/** Comparison text: no accents, lowercase, collapsed spaces. */
export const normalizeText = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** "  Bakelíta CARBURADÓR 110 c" → ["bakelita", "carburador", "110"]  (see the server version). */
export function tokenize(input) {
  const raw = normalizeText(input)
    .replace(/[^a-z0-9\-./_]+/g, ' ')
    .split(' ')
    .map((t) => t.replace(/^[-./_]+|[-./_]+$/g, '').slice(0, MAX_TOKEN_LEN))
    .filter((t) => t.length >= MIN_TOKEN);
  const uniq = [...new Set(raw)];
  return uniq.filter((t) => !uniq.some((o) => o !== t && o.includes(t))).slice(0, MAX_TOKENS);
}

/**
 * Relevance of a record (array of already-normalized fields) for the tokens; 0 = does not match
 * (some token is missing). Same scale as the server: exact field = 100; per token +8 equal,
 * +5 starts with it, +3 a word starts with it, +1 contains it.
 */
export function scoreFields(fields, tokens, full = '') {
  let score = full && fields.includes(full) ? 100 : 0;
  for (const t of tokens) {
    let best = 0;
    for (const f of fields) {
      if (!f || !f.includes(t)) continue;
      const v = f === t ? 8 : f.startsWith(t) ? 5 : f.includes(` ${t}`) ? 3 : 1;
      if (v > best) best = v;
    }
    if (!best) return 0;
    score += best;
  }
  return score;
}

/**
 * Filters and sorts by relevance. `getFields(item)` returns the searchable texts.
 * With no valid tokens it returns the list as-is (same order): "ba" does not filter.
 * Stable sort: on equal score it keeps the original order of the list.
 */
export function smartFilter(items, input, getFields) {
  const list = items || [];
  const tokens = Array.isArray(input) ? input : tokenize(input);
  if (!tokens.length) return list;
  const full = Array.isArray(input) ? '' : normalizeText(input);
  const scored = [];
  list.forEach((item, i) => {
    const s = scoreFields(getFields(item).map(normalizeText), tokens, full);
    if (s) scored.push([s, i, item]);
  });
  return scored.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[2]);
}
