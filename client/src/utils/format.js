const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });
const num = new Intl.NumberFormat('es-AR');

export const fmtMoney = (v) => money.format(Number(v || 0));
export const fmtNum = (v) => num.format(Number(v || 0));
export const fmtDate = (v) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('es-AR') : '—');
export const fmtDateTime = (v) => (v ? new Date(String(v).replace(' ', 'T')).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
export const today = () => new Date().toISOString().slice(0, 10);

export const ESTADOS = {
  PENDIENTE: { label: 'Pendiente', tone: 'amber' },
  APROBADO: { label: 'Aprobado', tone: 'sky' },
  EN_PICKING: { label: 'En picking', tone: 'violet' },
  EXPEDIDO: { label: 'Expedido', tone: 'emerald' },
  CANCELADO: { label: 'Cancelado', tone: 'rose' },
};
export const NEXT_ACTION = { PENDIENTE: 'Aprobar y reservar stock', APROBADO: 'Iniciar picking', EN_PICKING: 'Expedir' };

// ---- Transferencias Depósito ⇄ Punto de venta
export const TRANSFER_ESTADOS = {
  BORRADOR: { label: 'Borrador', tone: 'slate' },
  PENDIENTE: { label: 'Pendiente', tone: 'amber' },
  APROBADO: { label: 'Aprobado', tone: 'sky' },
  EN_PREPARACION: { label: 'En preparación', tone: 'violet' },
  DESPACHADO: { label: 'En tránsito', tone: 'brand' },
  RECIBIDO: { label: 'Entregado', tone: 'emerald' },
  PARCIALMENTE_DEVUELTO: { label: 'Parcialmente devuelto', tone: 'amber' },
  DEVUELTO: { label: 'Devuelto', tone: 'violet' },
  CERRADO: { label: 'Cerrado', tone: 'slate' },
  CANCELADO: { label: 'Cancelado', tone: 'rose' },
};
export const TIPO_ORIGEN = {
  PEDIDO_PUNTO_VENTA: { label: 'Pedido de PV', short: 'Pedido' },
  REPOSICION_DEPOSITO: { label: 'Reposición del depósito', short: 'Reposición' },
};
export const MOV_TIPOS = {
  INGRESO: { label: 'Ingreso', tone: 'emerald' },
  EGRESO: { label: 'Egreso', tone: 'rose' },
  TRANSFERENCIA: { label: 'Transferencia', tone: 'brand' },
  AJUSTE: { label: 'Ajuste', tone: 'amber' },
  DEVOLUCION: { label: 'Devolución', tone: 'violet' },
  REINGRESO: { label: 'Reingreso', tone: 'sky' },
};
/** Modalidades de reingreso PV → depósito. */
export const MODALIDAD_REINGRESO = { ARTICULO: 'Por artículo', REPOSICION: 'Por reposición' };
/** Indicador de disponibilidad del depósito (ver server/src/services/depotAvailability.js). */
export const DISPONIBILIDAD = {
  DISPONIBLE: { label: 'Disponible', tone: 'emerald' },
  BAJO: { label: 'Stock bajo', tone: 'amber' },
  SIN_STOCK: { label: 'Sin stock', tone: 'rose' },
};
