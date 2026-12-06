/** Browser-only: decode an image file to RGBA pixels, shrinking it so its longest side is at most `maxSide`. */
import { TRACE_MAX_SIDE } from './trace.js';

export const MAX_IMAGE_BYTES = 60 * 1024 * 1024;
export class ImageError extends Error { constructor(m) { super(m); this.name = 'ImportError'; } }

export async function decodeImage(file, maxSide = TRACE_MAX_SIDE) {
  if (!file) throw new ImageError('No image was chosen.');
  if (file.size === 0) throw new ImageError('The file is empty.');
  if (file.size > MAX_IMAGE_BYTES) throw new ImageError(`The image is larger than ${MAX_IMAGE_BYTES / 1048576} MB. Reduce it first.`);
  if (file.type && !/^image\/(png|jpeg|gif|webp|bmp)/.test(file.type)) throw new ImageError(`"${file.name}" is not a bitmap image this browser can trace (use PNG, JPEG, GIF, WebP or BMP).`);
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new ImageError(`"${file.name}" could not be read as an image. It may be damaged or in an unsupported format.`); }
  try {
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)); const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new ImageError('This browser could not create a drawing surface to read the image.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: img.data, originalWidth: bmp.width, originalHeight: bmp.height, scaled: scale < 1 };
  } finally { if (bmp.close) bmp.close(); }
}

/** Read a text file (size-checked). */
export async function readTextFile(file, maxBytes) {
  if (!file) throw new ImageError('No file was chosen.');
  if (file.size === 0) throw new ImageError('The file is empty.');
  if (file.size > maxBytes) throw new ImageError(`The file is ${(file.size / 1048576).toFixed(0)} MB; the limit is ${(maxBytes / 1048576).toFixed(0)} MB.`);
  try { return await file.text(); } catch { throw new ImageError(`"${file.name}" could not be read. It may have been moved or deleted.`); }
}
