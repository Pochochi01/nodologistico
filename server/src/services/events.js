import { EventEmitter } from 'node:events';

/**
 * Bus en memoria de eventos por complejo, consumido por SSE (/api/events/stream).
 * payload: { entity: 'order'|'transfer', type, id, estado?, point_of_sale_id?, cliente_id? }
 * Nota: en despliegues con varias instancias reemplazar por Redis pub/sub.
 */
export const bus = new EventEmitter();
bus.setMaxListeners(0);

import { invalidate } from './cache.js';

export const emitEvent = (complexId, payload) => {
  invalidate(`complex:${complexId}:`); // pedidos, transferencias, ventas o stock cambiaron: los agregados en caché ya no valen
  bus.emit(`complex:${complexId}`, payload);
};
export const emitOrderEvent = (complexId, payload) => emitEvent(complexId, { entity: 'order', ...payload });
export const emitTransferEvent = (complexId, payload) => emitEvent(complexId, { entity: 'transfer', ...payload });
