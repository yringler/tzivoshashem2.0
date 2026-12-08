/**
 * Small, dependency-free image helpers. Pure TS (no Node APIs) — runs in the browser too.
 *
 * Coordinate convention used throughout scan/: continuous image coordinates where pixel (i, j)
 * covers [i, i+1) × [j, j+1), i.e. its centre is at (i + 0.5, j + 0.5).
 */
import type { GrayImage, RgbaImage } from '@th/core/layout';

export interface Point {
  x: number;
  y: number;
}

export function makeGray(width: number, height: number, fill = 0): GrayImage {
  const data = new Uint8Array(width * height);
  if (fill !== 0) data.fill(fill);
  return { width, height, data };
}

/** Rec.601 luma, integer arithmetic. */
export function toGray(img: RgbaImage): GrayImage {
  const { width, height, data } = img;
  const n = width * height;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = (data[j]! * 77 + data[j + 1]! * 150 + data[j + 2]! * 29 + 128) >> 8;
  }
  return { width, height, data: out };
}

/** Gray → RGBA (opaque), e.g. for jsQR. */
export function grayToRgba(g: GrayImage): { width: number; height: number; data: Uint8ClampedArray } {
  const n = g.width * g.height;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const v = g.data[i]!;
    out[j] = v;
    out[j + 1] = v;
    out[j + 2] = v;
    out[j + 3] = 255;
  }
  return { width: g.width, height: g.height, data: out };
}

/** Integer-factor box (area-average) downscale. Continuous coords scale exactly by `factor`. */
export function downscale(g: GrayImage, factor: number): GrayImage {
  const f = Math.max(1, Math.floor(factor));
  if (f === 1) return g;
  const w = Math.floor(g.width / f);
  const h = Math.floor(g.height / f);
  const out = new Uint8Array(w * h);
  const acc = new Uint32Array(w);
  const area = f * f;
  const half = area >> 1;
  const src = g.data;
  const sw = g.width;
  for (let y = 0; y < h; y++) {
    acc.fill(0);
    for (let dy = 0; dy < f; dy++) {
      const row = (y * f + dy) * sw;
      for (let x = 0; x < w; x++) {
        let s = 0;
        const base = row + x * f;
        for (let dx = 0; dx < f; dx++) s += src[base + dx]!;
        acc[x] = acc[x]! + s;
      }
    }
    const orow = y * w;
    for (let x = 0; x < w; x++) out[orow + x] = ((acc[x]! + half) / area) | 0;
  }
  return { width: w, height: h, data: out };
}

/** Smallest integer factor so that max(width, height) / factor <= maxDim. */
export function downscaleFactorFor(g: { width: number; height: number }, maxDim: number): number {
  return Math.max(1, Math.ceil(Math.max(g.width, g.height) / maxDim));
}

/** Bilinear resize to an exact size. */
export function resize(g: GrayImage, width: number, height: number): GrayImage {
  const out = new Uint8Array(width * height);
  const sx = g.width / width;
  const sy = g.height / height;
  for (let y = 0; y < height; y++) {
    const cy = (y + 0.5) * sy;
    for (let x = 0; x < width; x++) {
      out[y * width + x] = Math.round(sampleBilinear(g, (x + 0.5) * sx, cy));
    }
  }
  return { width, height, data: out };
}

/** Summed-area table, size (w+1)*(h+1). Float64 so 12 MP images cannot overflow. */
export function integralImage(g: GrayImage): Float64Array {
  const { width: w, height: h, data } = g;
  const W = w + 1;
  const ii = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const r = y * w;
    const o = (y + 1) * W;
    const p = y * W;
    for (let x = 0; x < w; x++) {
      rowSum += data[r + x]!;
      ii[o + x + 1] = ii[p + x + 1]! + rowSum;
    }
  }
  return ii;
}

/** Sum over the pixel box [x0, x1) × [y0, y1) (clamped) from an integral image. */
function boxSum(ii: Float64Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  const W = w + 1;
  return ii[y1 * W + x1]! - ii[y0 * W + x1]! - ii[y1 * W + x0]! + ii[y0 * W + x0]!;
}

/** Box blur with radius r (window 2r+1), edges clamped to the valid region. */
export function boxBlur(g: GrayImage, r: number): GrayImage {
  if (r <= 0) return g;
  const { width: w, height: h } = g;
  const ii = integralImage(g);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      out[y * w + x] = Math.round(boxSum(ii, w, x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0)));
    }
  }
  return { width: w, height: h, data: out };
}

/** Otsu threshold over a histogram of 8-bit values. Values <= t are "dark". */
export function otsuFromValues(values: ArrayLike<number>): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < values.length; i++) hist[Math.max(0, Math.min(255, Math.round(values[i]!)))]! += 1;
  return otsuFromHistogram(hist);
}

export function otsuFromHistogram(hist: ArrayLike<number>): number {
  let total = 0;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) {
    total += hist[i]!;
    sumAll += i * hist[i]!;
  }
  let wB = 0;
  let sumB = 0;
  let best = -1;
  let bestT = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return bestT;
}

export function otsu(g: GrayImage): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < g.data.length; i++) hist[g.data[i]!]! += 1;
  return otsuFromHistogram(hist);
}

/**
 * Adaptive mean threshold: mask[i] = 1 where pixel < localMean(window 2r+1) - c.
 * 1 = dark/foreground.
 */
export function adaptiveThreshold(g: GrayImage, r: number, c: number, ii: Float64Array = integralImage(g)): Uint8Array {
  const { width: w, height: h, data } = g;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const mean = boxSum(ii, w, x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0));
      if (data[y * w + x]! < mean - c) mask[y * w + x] = 1;
    }
  }
  return mask;
}

/** Bilinear sample at continuous coordinates (pixel centres at +0.5). Clamps at the border. */
export function sampleBilinear(g: GrayImage, x: number, y: number): number {
  const w = g.width;
  const h = g.height;
  let fx = x - 0.5;
  let fy = y - 0.5;
  if (fx < 0) fx = 0;
  else if (fx > w - 1) fx = w - 1;
  if (fy < 0) fy = 0;
  else if (fy > h - 1) fy = h - 1;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const ax = fx - x0;
  const ay = fy - y0;
  const d = g.data;
  const r0 = y0 * w;
  const r1 = y1 * w;
  const top = d[r0 + x0]! + (d[r0 + x1]! - d[r0 + x0]!) * ax;
  const bot = d[r1 + x0]! + (d[r1 + x1]! - d[r1 + x0]!) * ax;
  return top + (bot - top) * ay;
}

/** Integer pixel crop, clamped to the image; out-of-image area is filled with `fill`. */
export function crop(g: GrayImage, x: number, y: number, w: number, h: number, fill = 255): GrayImage {
  const W = Math.max(1, Math.round(w));
  const H = Math.max(1, Math.round(h));
  const X = Math.round(x);
  const Y = Math.round(y);
  const out = new Uint8Array(W * H).fill(fill);
  for (let j = 0; j < H; j++) {
    const sy = Y + j;
    if (sy < 0 || sy >= g.height) continue;
    for (let i = 0; i < W; i++) {
      const sx = X + i;
      if (sx < 0 || sx >= g.width) continue;
      out[j * W + i] = g.data[sy * g.width + sx]!;
    }
  }
  return { width: W, height: H, data: out };
}

/** Rotate a gray image by 180°. */
export function rotate180(g: GrayImage): GrayImage {
  const out = new Uint8Array(g.data.length);
  const n = g.data.length;
  for (let i = 0; i < n; i++) out[i] = g.data[n - 1 - i]!;
  return { width: g.width, height: g.height, data: out };
}

/** Value at the given percentile (0..1) of the pixels in an integer box (clamped). */
export function percentileInBox(g: GrayImage, x0: number, y0: number, x1: number, y1: number, p: number): number {
  const hist = new Uint32Array(256);
  const X0 = Math.max(0, Math.floor(x0));
  const Y0 = Math.max(0, Math.floor(y0));
  const X1 = Math.min(g.width, Math.ceil(x1));
  const Y1 = Math.min(g.height, Math.ceil(y1));
  let n = 0;
  for (let y = Y0; y < Y1; y++) {
    const r = y * g.width;
    for (let x = X0; x < X1; x++) {
      hist[g.data[r + x]!]! += 1;
      n++;
    }
  }
  if (n === 0) return 255;
  const target = p * (n - 1);
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc > target) return v;
  }
  return 255;
}

/**
 * 1-D sliding max/min over [i - r, i + r] along `n` samples spaced `stride` apart, starting at
 * `off`. Monotonic deque: O(n) whatever r. `idx` is caller-provided scratch (length ≥ n).
 */
function slide1d(src: Uint8Array, dst: Uint8Array, off: number, n: number, stride: number, r: number, isMax: boolean, idx: Int32Array): void {
  let head = 0;
  let tail = 0;
  const better = isMax ? (a: number, b: number) => a >= b : (a: number, b: number) => a <= b;
  // Push samples 0..r before emitting output 0.
  let next = 0;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + r);
    for (; next <= hi; next++) {
      const v = src[off + next * stride]!;
      while (tail > head && better(v, src[off + idx[tail - 1]! * stride]!)) tail--;
      idx[tail++] = next;
    }
    while (idx[head]! < i - r) head++;
    dst[off + i * stride] = src[off + idx[head]! * stride]!;
  }
}

function rankFilter(g: GrayImage, r: number, isMax: boolean): GrayImage {
  const { width: w, height: h } = g;
  if (r <= 0) return { width: w, height: h, data: g.data.slice() };
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const idx = new Int32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) slide1d(g.data, tmp, y * w, w, 1, r, isMax, idx);
  for (let x = 0; x < w; x++) slide1d(tmp, out, x, h, w, r, isMax, idx);
  return { width: w, height: h, data: out };
}

/** Grayscale dilation: max over a (2r+1)² square. */
export function maxFilter(g: GrayImage, r: number): GrayImage {
  return rankFilter(g, Math.round(r), true);
}

/** Grayscale erosion: min over a (2r+1)² square. */
export function minFilter(g: GrayImage, r: number): GrayImage {
  return rankFilter(g, Math.round(r), false);
}

/**
 * Grayscale morphological closing (dilate, then erode) with a (2r+1)² square. Removes dark
 * features narrower than the square (pen strokes, a filled-in box, thin printed lines) and leaves
 * everything else as it was — in particular large dark regions and the edges between lit and
 * shaded paper, which a closing preserves exactly (it never moves an edge of a region bigger than
 * the square). Used to estimate the paper brightness under every pixel.
 */
export function closing(g: GrayImage, r: number): GrayImage {
  return minFilter(maxFilter(g, r), r);
}
