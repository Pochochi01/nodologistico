import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Root of the uploaded images — single source for the API (services/media.js) and the migrator (--reset).
 *   - PRODUCT_IMAGE_PATH defined → that folder.
 *   - Main database (depositos_distribucion) → server/uploads.
 *   - Any other database (tests, e2e) → server/uploads-<DB_NAME>.
 * So a `db:reset` of the test database NEVER touches the images of the real database.
 */
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAIN_DB = 'depositos_distribucion';

export function uploadRoot(env = process.env) {
  if (env.PRODUCT_IMAGE_PATH) return path.resolve(env.PRODUCT_IMAGE_PATH);
  const db = env.DB_NAME || MAIN_DB;
  if (db === MAIN_DB) return path.join(SERVER_DIR, 'uploads');
  return path.join(SERVER_DIR, `uploads-${db.replace(/[^\w-]/g, '_')}`);
}
