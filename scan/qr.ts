/**
 * QR decoding via jsQR (pure JS). Pure TS — no Node APIs.
 */
import jsQRModule from 'jsqr';
import { decodeQrPayload, type GrayImage, type QrPayload, type Rect } from '../core/layout.js';
import { crop, downscale, downscaleFactorFor, grayToRgba } from './image.js';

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
  source: 'rect' | 'top' | 'page' | 'original';
}

/**
 * Find and parse the sheet QR.
 * Tries, in order: an explicit mm rect on the rectified page (if given), the top third of the
 * rectified page, the whole rectified page, then the original image (downscaled to ≤2000 px).
 */
export function findQr(
  rectified: GrayImage,
  pxPerMm: number,
  opts: { qrRectMm?: Rect; original?: GrayImage } = {},
): QrResult | null {
  const tryImg = (g: GrayImage, source: QrResult['source']): QrResult | null => {
    const text = decodeQrText(g);
    if (text === null) return null;
    const payload = decodeQrPayload(text);
    return payload ? { payload, text, source } : null;
  };
  if (opts.qrRectMm) {
    const r = opts.qrRectMm;
    const m = 6; // mm margin (quiet zone + misregistration)
    const g = crop(rectified, (r.x - m) * pxPerMm, (r.y - m) * pxPerMm, (r.w + 2 * m) * pxPerMm, (r.h + 2 * m) * pxPerMm);
    const res = tryImg(g, 'rect');
    if (res) return res;
  }
  const top = crop(rectified, 0, 0, rectified.width, Math.round(rectified.height / 3));
  const t = tryImg(top, 'top');
  if (t) return t;
  const p = tryImg(rectified, 'page');
  if (p) return p;
  if (opts.original) {
    const o = opts.original;
    const f = downscaleFactorFor(o, 2000);
    const res = tryImg(downscale(o, f), 'original');
    if (res) return res;
    if (f > 1) {
      const res2 = tryImg(o, 'original');
      if (res2) return res2;
    }
  }
  return null;
}
