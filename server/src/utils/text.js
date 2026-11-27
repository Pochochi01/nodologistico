/** Utilidades de texto compartidas (catálogo, importación). */

const stripAccents = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Slug URL-safe (máx. 60): "Rétén Suspensión" → "reten-suspension". */
export const slugify = (s) => stripAccents(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** Limpia un texto de entrada: sin caracteres de control, espacios colapsados y recortado. */
export const cleanText = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Clave de comparación: ignora mayúsculas, acentos y espacios extra ("  Retén  suspensión" = "RETEN SUSPENSION"). */
export const normKey = (s) => stripAccents(cleanText(s)).toUpperCase();
