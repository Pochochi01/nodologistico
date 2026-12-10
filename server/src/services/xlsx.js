import zlib from 'node:zlib';
import { HttpError } from '../utils/http.js';

/**
 * Minimal .xlsx reader (no dependencies): returns the FIRST worksheet as an array of rows (arrays of strings).
 * An .xlsx is a zip with XML parts; only what a data sheet needs is read: the shared strings and the cell values
 * (shared string, inline string, number, boolean, formula result). Styles, dates and merged cells are ignored —
 * the price import only needs text and numbers. Limits protect the server against zip bombs.
 */
const MAX_UNCOMPRESSED = 60 * 1024 * 1024;
const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

export const isXlsx = (buffer) => buffer?.length > 4 && buffer.readUInt32LE(0) === LOC_SIG;

/** Zip entries: name → () => Buffer (lazy, stored or deflate). */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  if (eocd < 0) throw new HttpError(400, 'El archivo Excel está dañado (no es un .xlsx válido)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) throw new HttpError(400, 'El archivo Excel está dañado');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries.set(name, () => {
      if (usize > MAX_UNCOMPRESSED) throw new HttpError(413, 'El archivo Excel es demasiado grande');
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_UNCOMPRESSED });
      throw new HttpError(400, 'Compresión de Excel no soportada');
    });
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
  : XML_ENT[e.toLowerCase()]));
/** Text of every <t> inside a fragment (rich text runs are concatenated). */
const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join('');

/** Column letters → 0-based index ("A" → 0, "AB" → 27). */
const colIndex = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** Numbers as Excel shows them (avoids 0.1+0.2 artifacts such as 1234.5000000000002). */
const fmtNumber = (v) => { const n = Number(v); return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : v; };

export function parseXlsx(buffer) {
  let entries;
  try { entries = readZip(buffer); } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, 'El archivo Excel está dañado'); }
  const get = (name) => entries.get(name)?.()?.toString('utf8');
  // first sheet in workbook order (workbook.xml → rels), falling back to sheet1.xml
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = get('xl/workbook.xml');
  const rels = get('xl/_rels/workbook.xml.rels');
  const rid = wb?.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const target = rid && rels?.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`))?.[1]
    || rid && rels?.match(new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`))?.[1];
  if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  const sheet = get(sheetPath);
  if (!sheet) throw new HttpError(400, 'El archivo Excel no tiene hojas con datos');
  const shared = [...(get('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  const rows = [];
  for (const rm of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const line = Number(rm[1].match(/\br="(\d+)"/)?.[1]) || rows.length + 1;
    const cells = [];
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const body = cm[2] || '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const idx = ref ? colIndex(ref) : cells.length;
      const type = attrs.match(/\bt="(\w+)"/)?.[1];
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(body);
      else if (type === 'str' || type === 'e') value = v !== undefined ? unescapeXml(v) : '';
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (v !== undefined) value = fmtNumber(unescapeXml(v));
      cells[idx] = value;
    }
    rows.push({ line, record: Array.from(cells, (c) => c ?? '') });
  }
  return rows;
}
