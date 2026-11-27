/**
 * Unit tests for smart search (no DB): tokenization, SQL builder and parity with the client.
 *   npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySearch, buildSearch, escapeLike, tokenize } from '../src/utils/search.js';
import * as client from '../../client/src/utils/search.js';

test('tokenize: order-independent, min 3 characters, normalized', () => {
  assert.deepEqual(tokenize('110 car bak'), ['110', 'car', 'bak']);
  assert.deepEqual(tokenize('bak c'), ['bak']);
  assert.deepEqual(tokenize('bak ca'), ['bak']);
  assert.deepEqual(tokenize('a'), []);
  assert.deepEqual(tokenize('ba'), []);
  assert.deepEqual(tokenize('  Bakelíta   CARBURADÓR, 110!! '), ['bakelita', 'carburador', '110']);
  assert.deepEqual(tokenize('car carburador CAR'), ['carburador'], 'drops duplicates and contained tokens');
  assert.deepEqual(tokenize('054-02 GM-AR110L 26X37X10,5'), ['054-02', 'gm-ar110l', '26x37x10'], 'keeps codes with dashes');
  assert.deepEqual(tokenize(null), []);
  assert.equal(tokenize('uno dos tres cuatro cinco seis siete ocho nueve diez').length, 8, 'token cap');
});

test('tokenize: the same tokens for any order of the words', () => {
  const key = (q) => tokenize(q).sort().join(' ');
  for (const q of ['bak car 110', '110 bak car', 'car 110 bak']) assert.equal(key(q), '110 bak car');
});

test('buildSearch: AND across tokens, OR across columns, escaped parameters', () => {
  const s = buildSearch('110 car', ['p.nombre', 'p.sku']);
  assert.equal(s.where, '(p.nombre LIKE ? OR p.sku LIKE ?) AND (p.nombre LIKE ? OR p.sku LIKE ?)');
  assert.deepEqual(s.params, ['%110%', '%110%', '%car%', '%car%']);
  assert.equal(s.score.split('?').length - 1, s.scoreParams.length, 'score placeholders match its parameters');
  assert.equal(buildSearch('ba', ['x']).active, false);
  assert.equal(escapeLike('50%_off\\'), '50\\%\\_off\\\\');
  const w = []; const p = [];
  const r = applySearch(w, p, 'x', ['a']);
  assert.equal(w.length, 0); assert.equal(r.orderBy, ''); assert.deepEqual(r.orderParams, []);
});

test('client: same tokenization and filtering/ranking by relevance', () => {
  for (const q of ['110 car bak', 'Bakelíta Carburadór', 'bak c', '054-02 x', 'car carburador']) assert.deepEqual(client.tokenize(q), tokenize(q), q);
  const items = [
    { n: 'TAPA CARBURADOR 110' },
    { n: 'BAKELITA CARBURADOR 110' },
    { n: 'BAKELITA ESCAPE' },
    { n: 'Bakelíta Carburadór 125' },
  ];
  const names = (q) => client.smartFilter(items, q, (i) => [i.n]).map((i) => i.n);
  for (const q of ['bakelita carburador 110', '110 carburador bakelita', '110 car bak', 'car 110 bak', 'bak car 110', '110 bakelita']) {
    assert.deepEqual(names(q), ['BAKELITA CARBURADOR 110'], q);
  }
  for (const q of ['bak car', 'bakelita car']) assert.deepEqual(names(q), ['BAKELITA CARBURADOR 110', 'Bakelíta Carburadór 125'], 'accents ignored');
  assert.deepEqual(names('carburador 110'), ['TAPA CARBURADOR 110', 'BAKELITA CARBURADOR 110']);
  assert.equal(names('ba').length, 4, 'fewer than 3 characters does not filter');
  assert.deepEqual(names('bak'), ['BAKELITA CARBURADOR 110', 'BAKELITA ESCAPE', 'Bakelíta Carburadór 125'], 'stable on equal score');
  assert.deepEqual(names('esc'), ['BAKELITA ESCAPE']);
  // relevance: starts with the token > word starts with it > contains it
  const r = client.smartFilter([{ n: 'XCARB' }, { n: 'TAPA CARB' }, { n: 'CARB' }], 'carb', (i) => [i.n]).map((i) => i.n);
  assert.deepEqual(r, ['CARB', 'TAPA CARB', 'XCARB']);
});
