// Unit tests: price-update import (matching rules) and the .xlsx reader. No database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPricePlan } from '../src/services/productPriceImport.js';
import { mapRecords, parseFile } from '../src/services/productImport.js';
import { parseXlsx } from '../src/services/xlsx.js';
import { makeXlsx } from './xlsxWriter.mjs';

/** In-memory context equivalent to loadPriceContext. */
function ctxOf(products) {
  const categoryName = new Map(); const providersOf = new Map(); const priceByProduct = new Map(); const productBySku = new Map();
  products.forEach((p, i) => {
    const id = i + 1;
    categoryName.set(id, p.categoria);
    providersOf.set(id, new Map(p.proveedores.map((v) => [v.toUpperCase(), v])));
    if (p.precio !== undefined) priceByProduct.set(id, p.precio);
    productBySku.set(p.sku.toUpperCase(), { id, sku: p.sku, nombre_producto: p.nombre, category_id: id });
  });
  return { complexId: 1, target: { list: { id: 1 } }, productBySku, categoryName, providersOf, priceByProduct };
}
const BASE = [
  { sku: 'RCC8-100', nombre: 'ACEITE SPARTA 20W50', categoria: 'ACEITE', proveedores: ['SPARTA'], precio: 5000 },
  { sku: 'RCC8-200', nombre: 'ACEITE SPARTA 10W40', categoria: 'ACEITE', proveedores: ['SPARTA', 'DISTRI SUR'], precio: 6000 },
  { sku: 'RET-1', nombre: 'Retén suspensión 26x37', categoria: 'Retenes', proveedores: ['FAR'] },
];
const row = (fila, categoria, proveedor, codigo, articulo, precio) => ({ fila, categoria, proveedor, codigo, articulo, precio });

test('Caso 1: coincidencia total y precio distinto → ACTUALIZADO', () => {
  const p = buildPricePlan([row(2, 'ACEITE', 'SPARTA', 'RCC8-100', 'ACEITE SPARTA 20W50', '7000')], ctxOf(BASE));
  assert.equal(p.filas[0].estado, 'ACTUALIZADO');
  assert.equal(p.filas[0].precio_anterior, 5000);
  assert.equal(p.filas[0].precio_nuevo, 7000);
  assert.deepEqual(p.updates, [{ productId: 1, precio: 7000 }]);
});

test('Comparación: sin mayúsculas, acentos ni espacios extra; cualquiera de los proveedores del artículo', () => {
  const p = buildPricePlan([
    row(2, '  aceite ', ' sparta', 'rcc8-100 ', '  aceite   sparta 20w50', '$ 7.000,50'),
    row(3, 'ACEITE', 'distri sur', 'RCC8-200', 'ACEITE SPARTA 10W40', '6500'),
    row(4, 'RETENES', 'far', 'ret-1', 'RETEN SUSPENSION 26X37', '1200'),
  ], ctxOf(BASE));
  assert.deepEqual(p.filas.map((f) => f.estado), ['ACTUALIZADO', 'ACTUALIZADO', 'ACTUALIZADO']);
  assert.equal(p.filas[0].precio_nuevo, 7000.5);
  assert.equal(p.filas[2].precio_anterior, null, 'sin precio previo');
  assert.match(p.filas[2].observacion, /Sin precio previo/);
});

test('Caso 2: coincidencia total y mismo precio → SIN_CAMBIOS (no se escribe)', () => {
  const p = buildPricePlan([row(2, 'ACEITE', 'SPARTA', 'RCC8-100', 'ACEITE SPARTA 20W50', '5.000')], ctxOf(BASE));
  assert.equal(p.filas[0].estado, 'SIN_CAMBIOS');
  assert.equal(p.updates.length, 0);
});

test('Caso 3: código inexistente o algún campo distinto → NO_ENCONTRADO con el motivo', () => {
  const p = buildPricePlan([
    row(2, 'ACEITE', 'SPARTA', 'NO-EXISTE', 'ACEITE SPARTA 20W50', '7000'),
    row(3, 'ACEITE', 'OTRO PROV', 'RCC8-100', 'ACEITE SPARTA 20W50', '7000'),
    row(4, 'LUBRICANTES', 'SPARTA', 'RCC8-200', 'ACEITE SPARTA 10W40', '7000'),
    row(5, 'Retenes', 'FAR', 'RET-1', 'RETEN DISTINTO', '7000'),
  ], ctxOf(BASE));
  assert.deepEqual(p.filas.map((f) => f.estado), ['NO_ENCONTRADO', 'NO_ENCONTRADO', 'NO_ENCONTRADO', 'NO_ENCONTRADO']);
  assert.match(p.filas[0].observacion, /no existe/);
  assert.match(p.filas[1].observacion, /proveedor/);
  assert.match(p.filas[2].observacion, /categoría/);
  assert.match(p.filas[3].observacion, /artículo/);
  assert.equal(p.updates.length, 0);
});

test('Caso 4: falta categoría, proveedor, código o artículo → INCOMPLETO', () => {
  const p = buildPricePlan([
    row(2, '', 'SPARTA', 'RCC8-100', 'ACEITE SPARTA 20W50', '7000'),
    row(3, 'ACEITE', '  ', 'RCC8-100', 'ACEITE SPARTA 20W50', '7000'),
    row(4, 'ACEITE', 'SPARTA', '', '', '7000'),
  ], ctxOf(BASE));
  assert.deepEqual(p.filas.map((f) => f.estado), ['INCOMPLETO', 'INCOMPLETO', 'INCOMPLETO']);
  assert.match(p.filas[2].observacion, /código, artículo/);
  assert.equal(p.updates.length, 0);
});

test('Errores: precio inválido o vacío', () => {
  const p = buildPricePlan([
    row(2, 'ACEITE', 'SPARTA', 'RCC8-100', 'ACEITE SPARTA 20W50', 'abc'),
    row(3, 'ACEITE', 'SPARTA', 'RCC8-200', 'ACEITE SPARTA 10W40', ''),
  ], ctxOf(BASE));
  assert.deepEqual(p.filas.map((f) => f.estado), ['ERROR', 'ERROR']);
  assert.match(p.filas[0].observacion, /Precio inválido/);
  assert.match(p.filas[1].observacion, /vacío/);
  assert.deepEqual(p.resumen, { total: 2, coincidencias: 0, actualizar: 0, sin_cambios: 0, no_encontrados: 0, incompletos: 0, errores: 2 });
});

test('Mismo artículo repetido (una fila por proveedor): mismo precio = sin cambios; otro precio = error, vale la primera', () => {
  const p = buildPricePlan([
    row(2, 'ACEITE', 'SPARTA', 'RCC8-200', 'ACEITE SPARTA 10W40', '6500'),
    row(3, 'ACEITE', 'DISTRI SUR', 'RCC8-200', 'ACEITE SPARTA 10W40', '6500'),
    row(4, 'ACEITE', 'DISTRI SUR', 'rcc8-200', 'ACEITE SPARTA 10W40', '9999'),
    row(5, 'ACEITE', 'OTRO', 'RCC8-200', 'ACEITE SPARTA 10W40', '1'),
  ], ctxOf(BASE));
  assert.deepEqual(p.filas.map((f) => f.estado), ['ACTUALIZADO', 'SIN_CAMBIOS', 'ERROR', 'NO_ENCONTRADO']);
  assert.match(p.filas[1].observacion, /ya considerado en la fila 2/);
  assert.match(p.filas[2].observacion, /Precio distinto al de la fila 2/);
  assert.deepEqual(p.updates, [{ productId: 2, precio: 6500 }], 'un solo precio por artículo');
});

test('Rendimiento: 10.000 filas contra 10.000 artículos en memoria (< 1 s)', () => {
  const prods = Array.from({ length: 10000 }, (_, i) => ({ sku: `SKU-${i}`, nombre: `ARTICULO ${i}`, categoria: `CAT ${i % 50}`, proveedores: [`PROV ${i % 30}`], precio: 100 + i }));
  const rows = prods.map((p, i) => row(i + 2, p.categoria, p.proveedores[0], p.sku, p.nombre, String(i % 3 ? p.precio : p.precio + 1)));
  const t0 = performance.now();
  const plan = buildPricePlan(rows, ctxOf(prods));
  const ms = performance.now() - t0;
  assert.equal(plan.resumen.total, 10000);
  assert.equal(plan.resumen.actualizar, 3334);
  assert.equal(plan.resumen.sin_cambios, 6666);
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
});

test('Excel (.xlsx): primera hoja, encabezado en cualquier orden, números y textos con acentos', () => {
  const buf = makeXlsx([
    [],
    ['Proveedor', 'Categoría', 'Código', 'Artículo', 'Precio'],
    ['SPARTA', 'ACEITE', 'RCC8-100', 'ACEITE SPARTA 20W50', 7000],
    ['FAR', 'Retenes', 1310, 'Retén "doble" & <junta>', 1234.5],
    [null, null, null, null, null],
    ['STM', 'BUJES', 'B-1', 'BUJE', 0.1 + 0.2],
  ]);
  const raw = parseXlsx(buf);
  assert.equal(raw[1].line, 2);
  const { rows, formato } = parseFile(buf);
  assert.equal(formato, 'xlsx');
  assert.equal(rows.length, 3, 'filas vacías ignoradas; encabezado en la fila 2');
  assert.deepEqual(rows[0], { fila: 3, proveedor: 'SPARTA', categoria: 'ACEITE', codigo: 'RCC8-100', articulo: 'ACEITE SPARTA 20W50', precio: '7000' });
  assert.equal(rows[1].codigo, '1310', 'código numérico como texto');
  assert.equal(rows[1].articulo, 'Retén "doble" & <junta>');
  assert.equal(rows[1].precio, '1234.5');
  assert.equal(rows[2].precio, '0.3', 'sin artefactos de coma flotante');
});

test('Excel dañado o vacío → 400 claro', () => {
  assert.throws(() => parseFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])), (e) => e.status === 400);
  assert.throws(() => mapRecords([]), /vacío/);
});
