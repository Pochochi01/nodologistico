/**
 * Optional optimization in the browser before uploading (reduces traffic: phone photos of 4–8 MB → ~200–400 KB).
 * Resizes to maxWidth (keeping proportion), respects the EXIF orientation and converts to WEBP.
 * It is just a convenience: the server ALWAYS validates and re-processes the image (sharp).
 * If the browser does not support something or the result is larger, the original file is uploaded.
 */
export async function optimizeImage(file, { maxWidth = 1400, quality = 0.82 } = {}) {
  if (!file?.type?.startsWith('image/') || typeof createImageBitmap !== 'function') return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxWidth / bitmap.width, maxWidth / bitmap.height);
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'imagen'}.webp`, { type: 'image/webp' });
  } catch {
    return file;
  } finally {
    bitmap?.close?.();
  }
}
