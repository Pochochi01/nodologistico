const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });

/** Formato de moneda para textos generados por el servidor (PDF, mensajes de WhatsApp/correo). */
export const fmtMoneyPlain = (v) => money.format(Number(v || 0)).replace(/ /g, ' ');
