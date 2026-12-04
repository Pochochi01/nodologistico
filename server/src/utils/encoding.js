/**
 * Repair of CP437 mojibake ("pol├¡tica" → "política"): UTF-8 bytes that were decoded with the Windows console code
 * page 437 and saved again as UTF-8. Used by db/scripts/fix-encoding.js (npm run db:fix-encoding).
 */
// CP437 bytes 0x80–0xFF (index = byte − 0x80)
const CP437_HIGH = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
if ([...CP437_HIGH].length !== 128) throw new Error('Tabla CP437 incompleta');
const TO_BYTE = new Map([...CP437_HIGH].map((ch, i) => [ch, 0x80 + i]));
const UTF8 = new TextDecoder('utf-8', { fatal: true });
// Lead characters of UTF-8 sequences seen as CP437 (C2–F4 → ┬ ├ … ): quick pre-filter
export const SUSPECT = /[┬├┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪Γ]/;

/** Returns the repaired text, or null when the value is not CP437 mojibake. */
export function repair(text) {
  if (typeof text !== 'string' || !SUSPECT.test(text)) return null;
  const bytes = [];
  let multibyte = false;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code < 0x80) { bytes.push(code); continue; }
    const b = TO_BYTE.get(ch);
    if (b === undefined) return null; // not representable in CP437 → genuine text
    bytes.push(b);
    if (b >= 0xc2) multibyte = true;
  }
  if (!multibyte) return null;
  let out;
  try { out = UTF8.decode(Uint8Array.from(bytes)); } catch { return null; }
  // eslint-disable-next-line no-control-regex
  if (out === text || /[\u0080-\u009f]/.test(out)) return null;
  return out;
}

