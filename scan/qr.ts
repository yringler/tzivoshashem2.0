/**
 * QR decoding via jsQR (pure JS). Pure TS — no Node APIs.
 */
import jsQRModule from 'jsqr';
import { decodeQrPayload, type GrayImage, type QrPayload, type Rect } from '../core/layout.js';
import { boxBlur, crop, downscale, downscaleFactorFor, grayToRgba } from './image.js';

type JsQrFn = (data: Uint8ClampedArray, width: number, height: number, opts?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }) => { data: string } | null;

/** jsQR is a UMD/CJS bundle; depending on the bundler the default import may be wrapped once. */
function resolveJsQr(): JsQrFn {
  const m: unknown = jsQRModule;
  if (typeof m === 'function') return m as JsQrFn;
  const inner = (m as { default?: unknown }).default;
  if (typeof inner === 'function') return inner as JsQrFn;
  throw new Error('jsqr module has an unexpected shape');
}
const jsQR = resolveJsQr();

/** Decode raw QR text from a grayscale image, or null. */
export function decodeQrText(g: GrayImage): string | null {
  const rgba = grayToRgba(g);
  const r = jsQR(rgba.data, rgba.width, rgba.height, { inversionAttempts: 'dontInvert' });
  return r ? r.data : null;
}

export interface QrResult {
  payload: QrPayload;
  text: string;
  /** Which attempt succeeded (for warnings/debugging). */
  source: 'rect' | 'topRight' | 'top' | 'page' | 'original';
}

/**
 * Find and parse the sheet QR.
 * Tries, in order: an explicit mm rect on the rectified page (if given), the top-right band of the
 * rectified page (where print/ puts it), the top third, the whole page, then the original image.
 * Each region is tried lightly smoothed first (noise/JPEG grain trips jsQR's binariser) and raw.
 */
export function findQr(
  rectified: GrayImage,
  pxPerMm: number,
  opts: { qrRectMm?: Rect; original?: GrayImage } = {},
): QrResult | null {
  const tryImg = (g: GrayImage, source: QrResult['source']): QrResult | null => {
    for (const img of [boxBlur(g, 1), g]) {
      const text = decodeQrText(img);
      if (text === null) continue;
      const payload = decodeQrPayload(text);
      if (payload) return { payload, text, source };
    }
    return null;
  };
  const W = rectified.width;
  const H = rectified.height;
  const regions: [GrayImage, QrResult['source']][] = [];
  if (opts.qrRectMm) {
    const r = opts.qrRectMm;
    const m = 6; // mm margin (quiet zone + misregistration)
    regions.push([crop(rectified, (r.x - m) * pxPerMm, (r.y - m) * pxPerMm, (r.w + 2 * m) * pxPerMm, (r.h + 2 * m) * pxPerMm), 'rect']);
  }
  regions.push([crop(rectified, Math.round(W * 0.45), 0, W - Math.round(W * 0.45), Math.round(H * 0.2)), 'topRight']);
  regions.push([crop(rectified, 0, 0, W, Math.round(H / 3)), 'top']);
  regions.push([rectified, 'page']);
  for (const [g, source] of regions) {
    const res = tryImg(g, source);
    if (res) return res;
  }
  if (opts.original) {
    const o = opts.original;
    const res = tryImg(downscale(o, downscaleFactorFor(o, 2000)), 'original');
    if (res) return res;
  }
  return null;
}
