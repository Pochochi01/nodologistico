import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repair } from '../src/utils/encoding.js';

test('repara mojibake CP437 (texto de producción)', () => {
  assert.equal(repair('Configurar pol├¡tica FIFO/FEFO y par├ímetros log├¡sticos'), 'Configurar política FIFO/FEFO y parámetros logísticos');
  for (const [bad, ok] of [['Configuraci├│n', 'Configuración'], ['Recepci├│n', 'Recepción'], ['Ubicaci├│n', 'Ubicación'], ['Dep├│sito', 'Depósito'],
    ['Operaci├│n', 'Operación'], ['Caf├⌐ molido', 'Café molido'], ['┬┐Seguro?', '¿Seguro?'], ['A├æO', 'AÑO']]) assert.equal(repair(bad), ok);
});

test('no toca texto legítimo', () => {
  for (const ok of ['Ñandú', 'Configuración', 'Política', '→ Caja', '├── assets/', 'normal', '', '½ kg', 'Γ']) assert.equal(repair(ok), null);
  assert.equal(repair(null), null);
});
