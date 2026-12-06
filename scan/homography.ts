/**
 * Planar homographies (3x3, row-major, h[8] normalised to 1 where possible). Pure TS.
 */
import type { GrayImage } from '../core/layout.js';
import { sampleBilinear, type Point } from './image.js';

/** Row-major 3x3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/**
 * Solve A x = b in place (A is n×n row-major, length n*n) by Gaussian elimination with partial
 * pivoting. Returns null if singular.
 */
export function solveLinear(A: number[], b: number[], n: number): number[] | null {
  const a = A.slice();
  const x = b.slice();
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(a[col * n + col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(a[r * n + col]!);
      if (v > best) {
        best = v;
        piv = r;
      }
    }
    if (best < 1e-12) return null;
    if (piv !== col) {
      for (let c = 0; c < n; c++) {
        const t = a[col * n + c]!;
        a[col * n + c] = a[piv * n + c]!;
        a[piv * n + c] = t;
      }
      const t = x[col]!;
      x[col] = x[piv]!;
      x[piv] = t;
    }
    const d = a[col * n + col]!;
    for (let r = col + 1; r < n; r++) {
      const f = a[r * n + col]! / d;
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r * n + c]! -= f * a[col * n + c]!;
      x[r]! -= f * x[col]!;
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = x[r]!;
    for (let c = r + 1; c < n; c++) s -= a[r * n + c]! * x[c]!;
    x[r] = s / a[r * n + r]!;
  }
  return x;
}

/** Hartley normalisation: centroid to origin, mean distance √2. */
function normalisation(pts: readonly Point[]): Mat3 {
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p.x - cx, p.y - cy);
  d /= pts.length;
  const s = d > 0 ? Math.SQRT2 / d : 1;
  return [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1];
}

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const o = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
    }
  }
  return o as Mat3;
}

export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) throw new Error('singular homography');
  const inv: Mat3 = [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
  return normalise(inv);
}

function normalise(m: Mat3): Mat3 {
  const s = m[8];
  if (Math.abs(s) < 1e-15) return m;
  return m.map((v) => v / s) as Mat3;
}

export function apply(H: Mat3, x: number, y: number): Point {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
}

/**
 * Homography mapping src[i] → dst[i]. Exactly 4 points: direct 8×8 DLT solve. More: linear least
 * squares (normal equations). Coordinates are Hartley-normalised first for conditioning.
 */
export function solveHomography(src: readonly Point[], dst: readonly Point[]): Mat3 {
  if (src.length !== dst.length || src.length < 4) throw new Error('homography needs ≥4 point pairs');
  const Ts = normalisation(src);
  const Td = normalisation(dst);
  const s = src.map((p) => apply(Ts, p.x, p.y));
  const d = dst.map((p) => apply(Td, p.x, p.y));
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const X = s[i]!.x;
    const Y = s[i]!.y;
    const x = d[i]!.x;
    const y = d[i]!.y;
    rows.push([X, Y, 1, 0, 0, 0, -X * x, -Y * x]);
    rhs.push(x);
    rows.push([0, 0, 0, X, Y, 1, -X * y, -Y * y]);
    rhs.push(y);
  }
  const h = leastSquares(rows, rhs, 8);
  if (!h) throw new Error('degenerate point configuration for homography');
  const Hn: Mat3 = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
  return normalise(multiply(invert(Td), multiply(Hn, Ts)));
}

/** Least-squares affine map src → dst (≥3 points), returned as a Mat3 with bottom row 0 0 1. */
export function solveAffine(src: readonly Point[], dst: readonly Point[]): Mat3 {
  if (src.length !== dst.length || src.length < 3) throw new Error('affine needs ≥3 point pairs');
  const Ts = normalisation(src);
  const Td = normalisation(dst);
  const s = src.map((p) => apply(Ts, p.x, p.y));
  const d = dst.map((p) => apply(Td, p.x, p.y));
  const rows: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < s.length; i++) {
    rows.push([s[i]!.x, s[i]!.y, 1, 0, 0, 0]);
    rhs.push(d[i]!.x);
    rows.push([0, 0, 0, s[i]!.x, s[i]!.y, 1]);
    rhs.push(d[i]!.y);
  }
  const a = leastSquares(rows, rhs, 6);
  if (!a) throw new Error('degenerate point configuration for affine');
  const An: Mat3 = [a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!, 0, 0, 1];
  return normalise(multiply(invert(Td), multiply(An, Ts)));
}

function leastSquares(rows: number[][], rhs: number[], n: number): number[] | null {
  if (rows.length === n) return solveLinear(rows.flat(), rhs, n);
  const AtA = new Array<number>(n * n).fill(0);
  const Atb = new Array<number>(n).fill(0);
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k]!;
    for (let i = 0; i < n; i++) {
      Atb[i]! += r[i]! * rhs[k]!;
      for (let j = 0; j < n; j++) AtA[i * n + j]! += r[i]! * r[j]!;
    }
  }
  return solveLinear(AtA, Atb, n);
}

/**
 * Render the page (in mm) as a rectified grayscale image.
 * `H` maps page millimetres → source image continuous pixel coordinates.
 * Output pixel (u, v) samples page point ((u+0.5)/pxPerMm, (v+0.5)/pxPerMm) mm. Outside → 255.
 */
export function warpToPage(gray: GrayImage, H: Mat3, pageMm: { w: number; h: number }, pxPerMm: number): GrayImage {
  const W = Math.round(pageMm.w * pxPerMm);
  const Ht = Math.round(pageMm.h * pxPerMm);
  const out = new Uint8Array(W * Ht);
  const [a, b, c, d, e, f, g, h, i] = H;
  const sw = gray.width;
  const sh = gray.height;
  const src = gray.data;
  const inv = 1 / pxPerMm;
  for (let v = 0; v < Ht; v++) {
    const Y = (v + 0.5) * inv;
    const bx = b * Y + c;
    const by = e * Y + f;
    const bw = h * Y + i;
    const row = v * W;
    for (let u = 0; u < W; u++) {
      const X = (u + 0.5) * inv;
      const w = g * X + bw;
      const x = (a * X + bx) / w - 0.5;
      const y = (d * X + by) / w - 0.5;
      if (x < -0.5 || y < -0.5 || x > sw - 0.5 || y > sh - 0.5) {
        out[row + u] = 255;
        continue;
      }
      let x0 = Math.floor(x);
      let y0 = Math.floor(y);
      let ax = x - x0;
      let ay = y - y0;
      if (x0 < 0) {
        x0 = 0;
        ax = 0;
      }
      if (y0 < 0) {
        y0 = 0;
        ay = 0;
      }
      const x1 = x0 + 1 < sw ? x0 + 1 : x0;
      const y1 = y0 + 1 < sh ? y0 + 1 : y0;
      const r0 = y0 * sw;
      const r1 = y1 * sw;
      const top = src[r0 + x0]! + (src[r0 + x1]! - src[r0 + x0]!) * ax;
      const bot = src[r1 + x0]! + (src[r1 + x1]! - src[r1 + x0]!) * ax;
      out[row + u] = (top + (bot - top) * ay + 0.5) | 0;
    }
  }
  return { width: W, height: Ht, data: out };
}

/** Generic warp: output pixel (u,v) (centre) mapped through `H` into `src` (continuous coords). */
export function warpImage(src: GrayImage, H: Mat3, width: number, height: number, fill = 255): GrayImage {
  const out = new Uint8Array(width * height);
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const p = apply(H, u + 0.5, v + 0.5);
      out[v * width + u] =
        p.x < 0 || p.y < 0 || p.x > src.width || p.y > src.height ? fill : Math.round(sampleBilinear(src, p.x, p.y));
    }
  }
  return { width, height, data: out };
}
