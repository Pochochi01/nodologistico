/**
 * Smart search shared by every listing endpoint.
 *
 * Model: the text is split into independent tokens; each token must appear (as a substring) in at least
 * one of the searchable columns, and every token must match (AND). Word order does not matter:
 * "110 car bak" ≡ "bak car 110" → finds "BAKELITA CARBURADOR 110".
 *
 * Normalization: case and accents are ignored on both sides. The input is normalized here, and the
 * tables use utf8mb4_unicode_ci (case- and accent-insensitive), so LIKE '%bak%' matches "Bakelíta"
 * with no extra columns or functions on the column (which would make the condition non-sargable).
 *
 * The client-side mirror lives in client/src/utils/search.js (same rules); keep them in sync.
 */

/** Minimum length for a token to filter ("bak c" filters only by "bak"). */
export const MIN_TOKEN = 3;
/** Caps (anti-abuse): tokens per search and characters per token. */
export const MAX_TOKENS = 8;
export const MAX_TOKEN_LEN = 40;

const stripAccents = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * "  Bakelíta, CARBURADÓR 110 c " → ["bakelita", "carburador", "110"].
 * - lowercase, no accents, any non-alphanumeric character acts as a separator,
 *   except - . / _ inside a token (codes such as "054-02", "GM-AR110L", "1/2");
 * - drops tokens shorter than MIN_TOKEN, removes duplicates and tokens already contained in another
 *   ("car" is redundant if "carburador" is present: the result does not change and the query is lighter).
 */
export function tokenize(input) {
  const raw = stripAccents(String(input ?? '')).toLowerCase()
    .replace(/[^a-z0-9\-./_]+/g, ' ')
    .split(' ')
    .map((t) => t.replace(/^[-./_]+|[-./_]+$/g, '').slice(0, MAX_TOKEN_LEN))
    .filter((t) => t.length >= MIN_TOKEN);
  const uniq = [...new Set(raw)];
  return uniq.filter((t) => !uniq.some((o) => o !== t && o.includes(t))).slice(0, MAX_TOKENS);
}

/** Escapes the LIKE wildcards (% _ \) so user input never acts as a pattern. */
export const escapeLike = (s) => String(s).replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * Builds the WHERE fragment and the relevance expression for a set of columns.
 *
 * @param {string} input     text typed by the user
 * @param {string[]} columns SQL expressions to search (trusted constants from the code, never user input)
 * @returns {{ tokens: string[], active: boolean, where: string|null, params: any[], score: string, scoreParams: any[] }}
 *
 * WHERE:  (c1 LIKE '%t1%' OR c2 LIKE '%t1%') AND (c1 LIKE '%t2%' OR c2 LIKE '%t2%') ...
 * SCORE (higher = more relevant; all rows already contain every token):
 *   +100 a column equals the full text (e.g. an exact SKU)
 *   per token, the best of its columns:
 *     +8 the column equals the token  ·  +5 starts with the token  ·  +3 a word starts with the token  ·  +1 contains it
 */
export function buildSearch(input, columns) {
  const tokens = tokenize(input);
  if (!tokens.length || !columns.length) return { tokens, active: false, where: null, params: [], score: '0', scoreParams: [] };

  const where = [];
  const params = [];
  const scoreParts = [];
  const scoreParams = [];
  for (const t of tokens) {
    const e = escapeLike(t);
    where.push(`(${columns.map((c) => `${c} LIKE ?`).join(' OR ')})`);
    columns.forEach(() => params.push(`%${e}%`));
    scoreParts.push(`GREATEST(${columns.map((c) => `CASE WHEN ${c} = ? THEN 8 WHEN ${c} LIKE ? THEN 5 WHEN ${c} LIKE ? THEN 3 ELSE 1 END`).join(', ')})`);
    columns.forEach(() => scoreParams.push(t, `${e}%`, `% ${e}%`));
  }
  const full = String(input).trim().replace(/\s+/g, ' ').slice(0, 200);
  scoreParts.unshift(`(${columns.map((c) => `${c} = ?`).join(' OR ')}) * 100`);
  scoreParams.unshift(...columns.map(() => full));
  return { tokens, active: true, where: where.join(' AND '), params, score: scoreParts.join(' + '), scoreParams };
}

/**
 * Helper for the typical WHERE-array pattern used in the controllers:
 *   const s = applySearch(where, params, req.query.q, ['p.nombre_producto', 'p.sku']);
 *   ... ORDER BY ${s.orderBy}p.nombre_producto
 * Adds the condition when there are valid tokens and returns the ORDER BY prefix (with its parameters,
 * which must go after the WHERE ones; use orderParams).
 */
export function applySearch(where, params, input, columns) {
  const s = buildSearch(input, columns);
  if (!s.active) return { ...s, orderBy: '', orderParams: [] };
  where.push(s.where);
  params.push(...s.params);
  return { ...s, orderBy: `(${s.score}) DESC, `, orderParams: s.scoreParams };
}
