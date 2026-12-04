/**
 * Repairs text corrupted as "pol├¡tica" / "par├ímetros" (mojibake) in EVERY text column of the database.
 *
 * Cause: a UTF-8 dump passed through a Windows console redirection (PowerShell/cmd `>`) was decoded with the OEM
 * code page 437 and written back as UTF-8: each byte of "í" (C3 AD) became the CP437 characters "├" and "¡".
 * The repair is the exact inverse: text → CP437 bytes → strict UTF-8 decoding. A value is changed ONLY when
 *   1. every character exists in CP437 (otherwise it is real text: "→", "€", Chinese… → untouched), and
 *   2. the resulting bytes are valid UTF-8 (fatal decoder) and contain at least one multibyte sequence.
 * Legitimate Spanish text ("Ñandú", "Configuración") never passes rule 2, so it is never modified.
 *
 *   npm run db:fix-encoding                       → SIMULATION: lists what would change (no writes)
 *   npm run db:fix-encoding -- --aplicar          → applies inside a transaction (all or nothing)
 *   npm run db:fix-encoding -- --aplicar --incluir-inmutables
 *        also repairs the append-only tables (audit_log, pos_controls, pos_control_items, cash_expenses of closed
 *        sessions): drops their protection triggers, repairs, and recreates them with the same definition.
 * Back up first: mysqldump --single-transaction --default-character-set=utf8mb4 --result-file=respaldo.sql <db>
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { SUSPECT, repair } from '../../src/utils/encoding.js';

const APPLY = process.argv.includes('--aplicar');
const IMMUTABLE = process.argv.includes('--incluir-inmutables');

const TRIGGERS = ['trg_audit_no_update', 'trg_audit_no_delete', 'trg_ctrl_no_update', 'trg_ctrl_no_delete',
  'trg_ctrli_no_update', 'trg_ctrli_no_delete', 'trg_exp_open_ins', 'trg_exp_open_upd', 'trg_exp_open_del'];
const PROTECTED = new Set(['audit_log', 'pos_controls', 'pos_control_items', 'cash_expenses']);

const conn = await mysql.createConnection({
  host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'depositos_distribucion', charset: 'utf8mb4_unicode_ci',
});
try {
  const [cols] = await conn.query(
    `SELECT c.table_name AS t, c.column_name AS c,
            (SELECT GROUP_CONCAT(k.column_name ORDER BY k.ordinal_position) FROM information_schema.key_column_usage k
              WHERE k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.constraint_name = 'PRIMARY') AS pk
       FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
      WHERE c.table_schema = DATABASE() AND tb.table_type = 'BASE TABLE' AND c.generation_expression = ''
        AND c.data_type IN ('char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext', 'json')`);
  const changes = [];
  for (const { t, c, pk } of cols) {
    if (!pk) continue;
    const keys = pk.split(',');
    const [rows] = await conn.query(`SELECT ${keys.map((k) => `\`${k}\``).join(', ')}, \`${c}\` AS v FROM \`${t}\` WHERE \`${c}\` REGEXP ?`, [SUSPECT.source]);
    for (const r of rows) {
      const isJson = r.v !== null && typeof r.v === 'object';
      const before = isJson ? JSON.stringify(r.v) : r.v;
      const after = repair(before);
      if (after !== null) changes.push({ t, c, keys, key: keys.map((k) => r[k]), before, after });
    }
  }
  const skipped = IMMUTABLE ? [] : changes.filter((x) => PROTECTED.has(x.t));
  const todo = changes.filter((x) => IMMUTABLE || !PROTECTED.has(x.t));
  const summary = {};
  for (const x of changes) summary[`${x.t}.${x.c}`] = (summary[`${x.t}.${x.c}`] || 0) + 1;
  console.log(`${changes.length} valor(es) con texto corrupto${changes.length ? ':' : '.'}`);
  if (changes.length) console.table(summary);
  for (const x of changes.slice(0, 15)) console.log(`  ${x.t}.${x.c} [${x.key.join(',')}]  "${String(x.before).slice(0, 70)}"  →  "${String(x.after).slice(0, 70)}"`);
  if (skipped.length) console.log(`${skipped.length} en tablas protegidas (auditoría / revisiones / gastos cerrados): agregue --incluir-inmutables para repararlos.`);
  if (!APPLY) { console.log('SIMULACIÓN: no se modificó nada. Use --aplicar para corregir.'); } else if (todo.length) {
    let saved = [];
    if (IMMUTABLE) {
      const [defs] = await conn.query('SELECT trigger_name, action_timing, event_manipulation, event_object_table, action_statement FROM information_schema.triggers WHERE trigger_schema = DATABASE() AND trigger_name IN (?)', [TRIGGERS]);
      saved = defs;
      for (const d of defs) await conn.query(`DROP TRIGGER IF EXISTS \`${d.TRIGGER_NAME ?? d.trigger_name}\``);
    }
    try {
      await conn.beginTransaction();
      for (const x of todo) {
        await conn.query(`UPDATE \`${x.t}\` SET \`${x.c}\` = ? WHERE ${x.keys.map((k) => `\`${k}\` = ?`).join(' AND ')}`, [x.after, ...x.key]);
      }
      await conn.commit();
      console.log(`Corregidos ${todo.length} valor(es).`);
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      for (const d of saved) {
        const g = (k) => d[k.toUpperCase()] ?? d[k];
        await conn.query(`CREATE TRIGGER \`${g('trigger_name')}\` ${g('action_timing')} ${g('event_manipulation')} ON \`${g('event_object_table')}\` FOR EACH ROW ${g('action_statement')}`);
      }
      if (saved.length) console.log(`Triggers de protección recreados: ${saved.length}.`);
    }
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  await conn.end();
}
