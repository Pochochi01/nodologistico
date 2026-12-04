/**
 * Migrador:
 *  1. Crea la BD si no existe y aplica schema.sql (línea base v1, idempotente: CREATE TABLE IF NOT EXISTS).
 *  2. Aplica en orden los archivos de db/migrations/*.sql que no figuren en schema_migrations.
 *     Cada migración corre una sola vez, por lo que puede contener ALTER TABLE.
 * Uso: npm run db:migrate   |   npm run db:migrate -- --reset   (DROP + recrea)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import 'dotenv/config';
import { uploadRoot } from '../src/config/uploads.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const dbName = process.env.DB_NAME || 'depositos_distribucion';
const reset = process.argv.includes('--reset');
/** SQL files are UTF-8; an editor-added BOM is removed so it never reaches MySQL. */
const readSql = (text) => text.replace(/^\uFEFF/, '');

const conn = await mysql.createConnection({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  multipleStatements: true,
  charset: 'utf8mb4_unicode_ci',
});

try {
  if (reset) {
    await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
    console.log(`Base ${dbName} eliminada`);
    // The images of the dropped database are deleted. ONLY that database's folder (uploadRoot): the test databases
    // use server/uploads-<db>, so resetting them never deletes the real database's images.
    await fs.rm(uploadRoot(), { recursive: true, force: true });
  }
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.query(`USE \`${dbName}\``);
  await conn.query(readSql(await fs.readFile(path.join(dir, 'schema.sql'), 'utf8')));
  console.log('Esquema base aplicado');

  await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    nombre VARCHAR(120) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB`);
  const [done] = await conn.query('SELECT nombre FROM schema_migrations');
  const applied = new Set(done.map((r) => r.nombre));
  const files = (await fs.readdir(path.join(dir, 'migrations'))).filter((f) => f.endsWith('.sql')).sort();

  for (const f of files) {
    if (applied.has(f)) continue;
    // DDL de MySQL hace commit implícito: si falla a mitad, la migración debe revisarse manualmente.
    await conn.query(readSql(await fs.readFile(path.join(dir, 'migrations', f), 'utf8')));
    await conn.query('INSERT INTO schema_migrations (nombre) VALUES (?)', [f]);
    console.log(`Migración aplicada: ${f}`);
  }
  console.log('Base al día');
} finally {
  await conn.end();
}
