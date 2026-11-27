/**
 * Transforma las fotos de /assets en piezas derivadas para la UI:
 * espejado, recorte, duotono de marca, desenfoque, viñeta, trama de puntos y composiciones.
 * Uso: npm run images   (salida: client/public/img/*.webp)
 */
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f) => path.join(root, 'assets', f);
const out = path.join(root, 'client', 'public', 'img');
await fs.mkdir(out, { recursive: true });

const A = {
  warehouse: src('centro-distribucion.1.1.jpg'),
  racks: src('interior-almacen-centro-logistico-espacio-almacenamiento-distribucion-organizados_896558-22467.avif'),
  sorter: src('centro-distribucion-sistema-clasificacion-automatizado-ia-generativa_547471-810.avif'),
  park: src('parques-industriales-queretaro_11zon.webp'),
  dock: src('IMG_2737-Edit-min-2-scaled.jpg'),
};

/** Duotono: mapea la luminancia entre un color oscuro y uno claro. */
async function duotone(input, w, h, dark, light, { flip = false, blur = 0, position = 'centre' } = {}) {
  let img = sharp(input).resize(w, h, { fit: 'cover', position });
  if (flip) img = img.flop();
  if (blur) img = img.blur(blur);
  const { data, info } = await img.grayscale().normalise().raw().toBuffer({ resolveWithObject: true });
  const rgb = Buffer.alloc(info.width * info.height * 3);
  for (let i = 0; i < data.length; i++) {
    const t = data[i * info.channels] / 255;
    rgb[i * 3] = dark[0] + (light[0] - dark[0]) * t;
    rgb[i * 3 + 1] = dark[1] + (light[1] - dark[1]) * t;
    rgb[i * 3 + 2] = dark[2] + (light[2] - dark[2]) * t;
  }
  return sharp(rgb, { raw: { width: info.width, height: info.height, channels: 3 } });
}

const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);
const dots = (w, h, color, op) => svg(w, h,
  `<defs><pattern id="d" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="${color}" fill-opacity="${op}"/></pattern></defs><rect width="100%" height="100%" fill="url(#d)"/>`);
const vignette = (w, h) => svg(w, h,
  `<defs><radialGradient id="v" cx="50%" cy="45%" r="75%"><stop offset="55%" stop-color="#05070f" stop-opacity="0"/><stop offset="100%" stop-color="#05070f" stop-opacity="0.85"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#v)"/>`);

const NAVY = [8, 12, 30];
const CYAN = [94, 234, 212];
const AMBER = [251, 191, 36];
const VIOLET = [167, 139, 250];

// 1) Hero: composición nave + parque industrial, espejado, duotono navy→cyan, trama y viñeta
{
  const W = 1920, H = 1080;
  const base = await (await duotone(A.warehouse, W, H, NAVY, CYAN, { flip: true })).png().toBuffer();
  const overlay = await (await duotone(A.park, W, Math.round(H * 0.55), NAVY, VIOLET, { flip: true, position: 'top' })).png().toBuffer();
  const fade = svg(W, Math.round(H * 0.55),
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`);
  const overlayFaded = await sharp(overlay).composite([{ input: fade, blend: 'dest-in' }]).png().toBuffer();
  await sharp(base)
    .composite([
      { input: overlayFaded, top: 0, left: 0, blend: 'screen' },
      { input: dots(W, H, '#0b1020', 0.55), blend: 'over' },
      { input: vignette(W, H), blend: 'over' },
    ])
    .modulate({ brightness: 0.8 })
    .webp({ quality: 72 })
    .toFile(path.join(out, 'hero.webp'));
}

// 2) Tarjetas del flujo logístico: cada foto con recorte, espejado y paleta propia
const cards = [
  ['flow-inbound.webp', A.dock, NAVY, AMBER, { flip: true, position: 'left' }],
  ['flow-storage.webp', A.racks, NAVY, CYAN, { flip: true }],
  ['flow-picking.webp', A.sorter, NAVY, VIOLET, { flip: true, position: 'right' }],
  ['flow-outbound.webp', A.park, NAVY, [52, 211, 153], { position: 'bottom' }],
];
for (const [name, file, d, l, opts] of cards) {
  const W = 800, H = 560;
  const img = await (await duotone(file, W, H, d, l, opts)).png().toBuffer();
  await sharp(img)
    .composite([{ input: dots(W, H, '#000', 0.35) }, { input: vignette(W, H) }])
    .webp({ quality: 70 })
    .toFile(path.join(out, name));
}

// 3) Fondo del login: racks desenfocados en duotono violeta
{
  const W = 1400, H = 1600;
  const img = await (await duotone(A.racks, W, H, NAVY, VIOLET, { blur: 6 })).png().toBuffer();
  await sharp(img).composite([{ input: dots(W, H, '#000', 0.4) }, { input: vignette(W, H) }])
    .webp({ quality: 65 }).toFile(path.join(out, 'login.webp'));
}

console.log('Imágenes generadas en', out);
