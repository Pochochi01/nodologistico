/**
 * RBAC diagnosis (read only). Run it on every environment (local PC and VPS) and compare the output:
 *
 *   npm run rbac:audit                 summary + modules per role of every complex
 *   npm run rbac:audit -- --rol "Encargado Depósito"     only that role
 *
 * It reports:
 *  - pending migrations (the usual cause of "this permission appears in production but not locally");
 *  - permissions checked by the code but missing in the database (they would never be assignable);
 *  - permissions in the database that no code checks (orphans: assigning them has no effect);
 *  - text with encoding damage in the permission catalog;
 *  - for each role: permissions and the menu modules it gets per user scope (same function as /auth/me).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { MODULES, modulesFor } from '../../src/services/modules.js';
import { SUSPECT } from '../../src/utils/encoding.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const onlyRole = (() => { const i = process.argv.indexOf('--rol'); return i > -1 ? process.argv[i + 1] : null; })();
const SCOPES_BY_AMBITO = { TODOS: ['ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA'], DEPOSITO: ['ADMIN_COMPLEJO', 'OPERARIO'], PUNTO_VENTA: ['PUNTO_VENTA'] };

async function walk(dir, out = []) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out); else if (/\.(js|jsx|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Permission codes the code actually checks (API middlewares, menu modules, UI checks). */
async function codesInCode() {
  const used = new Map();
  const add = (code, where) => { if (!used.has(code)) used.set(code, new Set()); used.get(code).add(where); };
  for (const m of MODULES) for (const p of m.perms || []) add(p, 'menú');
  const files = [...await walk(path.join(ROOT, 'server/src')), ...await walk(path.join(ROOT, 'client/src'))];
  for (const f of files) {
    const text = await fs.readFile(f, 'utf8');
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    const where = rel.startsWith('client') ? 'frontend' : 'backend';
    for (const call of text.matchAll(/(?:requirePerm|requirePermStaff|can)\(([^)]*)\)/g)) {
      for (const code of call[1].matchAll(/'([a-z_]+\.[a-z_.]+)'/g)) add(code[1], where);
    }
    // Declarative checks: state machines and action maps ({ perm: 'transfers.approve', ... })
    for (const m of text.matchAll(/\bperms?:\s*'([a-z_]+\.[a-z_.]+)'/g)) add(m[1], where);
  }
  return used;
}

const conn = await mysql.createConnection({
  host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'depositos_distribucion', charset: 'utf8mb4_unicode_ci',
});
try {
  const db = process.env.DB_NAME || 'depositos_distribucion';
  const files = (await fs.readdir(path.join(ROOT, 'server/db/migrations'))).filter((f) => f.endsWith('.sql')).sort();
  const [done] = await conn.query('SELECT nombre FROM schema_migrations');
  const applied = new Set(done.map((r) => r.nombre));
  const pending = files.filter((f) => !applied.has(f));
  console.log(`Base: ${db} · migraciones aplicadas ${files.length - pending.length}/${files.length}`);
  if (pending.length) console.log(`  PENDIENTES (ejecute npm run db:migrate): ${pending.join(', ')}`);

  const [perms] = await conn.query('SELECT codigo, modulo, descripcion FROM permissions ORDER BY modulo, codigo');
  const inDb = new Set(perms.map((p) => p.codigo));
  const used = await codesInCode();
  const missing = [...used.keys()].filter((c) => !inDb.has(c));
  const orphans = perms.filter((p) => !used.has(p.codigo)).map((p) => p.codigo);
  const broken = perms.filter((p) => SUSPECT.test(`${p.modulo} ${p.descripcion}`));
  console.log(`Permisos en la base: ${perms.length} · usados por el código: ${used.size}`);
  console.log(`  Usados por el código y AUSENTES en la base: ${missing.length ? missing.join(', ') : 'ninguno'}`);
  console.log(`  En la base sin uso (huérfanos): ${orphans.length ? orphans.join(', ') : 'ninguno'}`);
  console.log(`  Textos con codificación dañada: ${broken.length ? broken.map((p) => p.codigo).join(', ') + ' → npm run db:fix-encoding' : 'ninguno'}`);
  const [dups] = await conn.query('SELECT complex_id, nombre, COUNT(*) n FROM roles WHERE deleted_at IS NULL GROUP BY complex_id, nombre HAVING n > 1');
  console.log(`  Roles duplicados: ${dups.length ? dups.map((d) => `${d.nombre} (complejo ${d.complex_id})`).join(', ') : 'ninguno'}`);

  const [roles] = await conn.query(
    `SELECT r.id, r.complex_id, c.nombre AS complejo, r.nombre, r.ambito, r.activo,
            (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS usuarios,
            (SELECT GROUP_CONCAT(DISTINCT u.rol) FROM users u WHERE u.role_id = r.id) AS tipos
       FROM roles r LEFT JOIN complexes c ON c.id = r.complex_id
      WHERE r.deleted_at IS NULL ${onlyRole ? 'AND r.nombre = ?' : ''} ORDER BY r.complex_id IS NULL DESC, r.complex_id, r.nombre`, onlyRole ? [onlyRole] : []);
  const [rp] = await conn.query('SELECT role_id, permission_code FROM role_permissions');
  const byRole = new Map();
  for (const r of rp) { if (!byRole.has(r.role_id)) byRole.set(r.role_id, new Set()); byRole.get(r.role_id).add(r.permission_code); }
  for (const r of roles) {
    const set = r.activo ? (byRole.get(r.id) || new Set()) : new Set();
    console.log(`\n[${r.complejo || 'PLANTILLA'}] ${r.nombre} · ámbito ${r.ambito}${r.activo ? '' : ' · INACTIVO'} · ${r.usuarios} usuario(s)${r.tipos ? ` (${r.tipos})` : ''}`);
    console.log(`  permisos (${set.size}): ${[...set].sort().join(', ') || '—'}`);
    for (const scope of SCOPES_BY_AMBITO[r.ambito] || []) {
      console.log(`  menú como ${scope}: ${modulesFor({ rol: scope }, set).map((m) => m.label).join(' · ')}`);
    }
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  await conn.end();
}
