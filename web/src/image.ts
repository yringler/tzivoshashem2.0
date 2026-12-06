/** Browser image helpers: decode + downscale photos, grayscale crops → data URLs. */
import type { GrayImage, RgbaImage } from '../../core/layout.js';

function canvasOf(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas not available');
  return { canvas, ctx };
}

async function drawScaled(file: Blob, maxDim: number): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const out = canvasOf(w, h);
  out.ctx.imageSmoothingQuality = 'high';
  out.ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return out;
}

/**
 * Decode a photo to RGBA, downscaled so the long side is ≤ maxDim. 2800 px keeps ~10 px/mm on a Letter
 * sheet filling the frame (the scanner rectifies at 8 px/mm) while capping memory on phones (~31 MB).
 */
export async function fileToRgba(file: Blob, maxDim = 2800): Promise<RgbaImage> {
  const { canvas, ctx } = await drawScaled(file, maxDim);
  const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return { width: id.width, height: id.height, data: id.data };
}

/** Re-encode a photo as JPEG (long side ≤ maxDim) for upload; returns base64 without the data: prefix. */
export async function fileToJpegBase64(file: Blob, maxDim = 2400, quality = 0.85): Promise<string> {
  const { canvas } = await drawScaled(file, maxDim);
  const url = canvas.toDataURL('image/jpeg', quality);
  canvas.width = canvas.height = 0;
  return url.slice(url.indexOf(',') + 1);
}

export function grayToDataUrl(g: GrayImage): string {
  const { canvas, ctx } = canvasOf(g.width, g.height);
  const id = ctx.createImageData(g.width, g.height);
  for (let i = 0; i < g.data.length; i++) {
    const v = g.data[i] ?? 255;
    id.data[i * 4] = v;
    id.data[i * 4 + 1] = v;
    id.data[i * 4 + 2] = v;
    id.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return canvas.toDataURL('image/png');
}
