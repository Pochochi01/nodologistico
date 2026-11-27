/**
 * Micro-caché en memoria para lecturas agregadas costosas (catálogo público, dashboards).
 * - TTL corto; las operaciones de escritura del complejo la invalidan vía el bus de eventos (events.js).
 * - Deduplica cálculos concurrentes de la misma clave (una sola consulta aunque lleguen N pedidos a la vez).
 * - CACHE_TTL_MS=0 la desactiva. En despliegues con varias instancias, reemplazar por Redis.
 * Nunca se usa para datos transaccionales (stock al vender/despachar, precios al cotizar): esos son siempre en vivo.
 */
const store = new Map(); // key -> { value | promise, exp }
const disabled = () => process.env.CACHE_TTL_MS === '0';

export async function cached(key, ttlMs, compute) {
  if (disabled()) return compute();
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.exp > now) return hit.promise;
  const promise = compute();
  store.set(key, { promise, exp: now + ttlMs });
  try {
    return await promise;
  } catch (e) {
    store.delete(key); // no cachear errores
    throw e;
  }
}

/** Invalida todas las claves que empiezan con el prefijo (p. ej. `complex:3:`). */
export function invalidate(prefix) {
  for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k);
}

export const complexKey = (complexId, name) => `complex:${complexId}:${name}`;
