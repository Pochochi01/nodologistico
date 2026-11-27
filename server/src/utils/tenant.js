import { HttpError } from './http.js';

const TENANT_TABLES = new Set(['providers', 'products', 'sales_channels', 'price_lists', 'orders', 'users', 'receptions', 'points_of_sale', 'transfers']);

/** Verifica que el registro pertenezca al complejo activo; evita fugas entre tenants. */
export async function assertOwned(db, table, id, complexId, label = 'Registro') {
  if (!TENANT_TABLES.has(table)) throw new Error(`Tabla no tenant: ${table}`);
  const [rows] = await db.query(`SELECT id FROM ${table} WHERE id = ? AND complex_id = ?`, [id, complexId]);
  if (!rows.length) throw new HttpError(404, `${label} no encontrado en este complejo`);
}
