/**
 * Minimal ArUco DICT_4X4_50 detector for the page fiducials (ids 0..5). Pure TS.
 *
 * Pipeline: (downscaled) blur → adaptive threshold at a few window sizes → 4-connected dark
 * components → convex hull → quad (diameter + two farthest points) → refine edges with sub-pixel
 * line fits on the full-resolution image → sample the 6×6 module grid → check the black border and
 * match the 4×4 payload in all four rotations (≤1 bit error).
 */
import { ARUCO_4X4_50, FIDUCIAL_IDS, type GrayImage } from '@th/core/layout';
import {
  adaptiveThreshold,
  boxBlur,
  closing,
  downscale,
  downscaleFactorFor,
  integralImage,
  otsuFromValues,
  sampleBilinear,
  type Point,
} from './image.js';
import { apply, solveHomography } from './homography.js';

export interface DetectedMarker {
  id: number;
  /** Outer corners in full-resolution image px, in the marker's canonical order TL, TR, BR, BL. */
  corners: [Point, Point, Point, Point];
  /** Bit errors in the payload match (0 or 1). */
  hamming: number;
  /** Mean side length in px (full resolution). */
  size: number;
}

export interface DetectOptions {
  /** Detection runs on an image downscaled so its long side is ≤ this. Default 1600. */
  maxDetectDim?: number;
  /** Only report these ids. Default FIDUCIAL_IDS (corners 0..3 plus the mid-edge 4, 5). */
  ids?: readonly number[];
}

const MARKER_GRID = 6;

/** Detect fiducial markers in a grayscale image (any resolution). Best candidate per id. */
export function detectMarkers(gray: GrayImage, opts: DetectOptions = {}): DetectedMarker[] {
  const maxDim = opts.maxDetectDim ?? 1600;
  const wanted = opts.ids ?? FIDUCIAL_IDS;
  const factor = downscaleFactorFor(gray, maxDim);
  const small = boxBlur(downscale(gray, factor), 1);
  const ii = integralImage(small);
  const minDim = Math.min(small.width, small.height);

  const best = new Map<number, DetectedMarker>();
  const consider = (m: DetectedMarker): void => {
    if (!wanted.includes(m.id)) return;
    const prev = best.get(m.id);
    if (!prev || m.hamming < prev.hamming || (m.hamming === prev.hamming && m.size > prev.size)) best.set(m.id, m);
  };

  // A few window sizes: the threshold window must be comparable to (or larger than) a marker.
  const radii = [Math.round(minDim / 50), Math.round(minDim / 25), Math.round(minDim / 12)]
    .map((r) => Math.max(4, r))
    .filter((r, i, a) => a.indexOf(r) === i);
  const seen: Point[] = [];
  const masks: (() => Uint8Array)[] = radii.map((r) => () => adaptiveThreshold(small, r, 7, ii));
  // Fallback for uneven light: where a shadow edge runs beside a marker, shaded paper is darker
  // than the local mean and merges with the marker into a non-square blob. Divide out the lighting
  // first (image ÷ its closing, see readCells.paperModel), then threshold the flat image globally.
  masks.push(() => {
    const flat = flattenLighting(small, Math.max(8, Math.round(minDim / 16)));
    const m = new Uint8Array(flat.data.length);
    for (let i = 0; i < m.length; i++) m[i] = flat.data[i]! < 150 ? 1 : 0;
    return m;
  });
  for (const makeMask of masks) {
    const mask = makeMask();
    for (const quad of findQuads(mask, small.width, small.height)) {
      // Skip quads we have already decoded (same place, different threshold window).
      const c = centroid(quad);
      if (seen.some((s) => Math.hypot(s.x - c.x, s.y - c.y) < 3)) continue;
      const full = quad.map((p) => ({ x: p.x * factor, y: p.y * factor })) as Quad;
      const refined = refineQuad(gray, full) ?? full;
      const m = decodeQuad(gray, refined) ?? (refined === full ? null : decodeQuad(gray, full));
      if (m) {
        seen.push(c);
        consider(m);
      }
    }
    // Stop early once everything is found — or once all four corners are, which is all an older
    // sheet (printed before the mid-edge markers) has and enough for an exact fit on a new one.
    if (wanted.every((id) => best.has(id)) || [0, 1, 2, 3].every((id) => best.has(id))) break;
  }
  return [...best.values()].sort((a, b) => a.id - b.id);
}

/** `g` divided by its paper level (closing with a (2r+1)² square), scaled so paper ≈ 255. */
function flattenLighting(g: GrayImage, r: number): GrayImage {
  const paper = closing(boxBlur(g, 1), r);
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.round((255 * g.data[i]!) / Math.max(paper.data[i]!, 20)));
  return { width: g.width, height: g.height, data: out };
}

type Quad = [Point, Point, Point, Point];

function centroid(q: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of q) {
    x += p.x;
    y += p.y;
  }
  return { x: x / q.length, y: y / q.length };
}

// ───────────────────────── components → quads ─────────────────────────

interface Comp {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

/** Candidate quads (clockwise in y-down image coords) from dark connected components. */
function findQuads(mask: Uint8Array, w: number, h: number): Quad[] {
  const labels = new Int32Array(w * h);
  const parent: number[] = [0];
  const find = (a: number): number => {
    while (parent[a]! !== a) {
      parent[a] = parent[parent[a]!]!;
      a = parent[a]!;
    }
    return a;
  };
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const left = x > 0 ? labels[i - 1]! : 0;
      const up = y > 0 ? labels[i - w]! : 0;
      if (left && up) {
        const a = find(left);
        const b = find(up);
        labels[i] = Math.min(a, b);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      } else if (left || up) {
        labels[i] = left || up;
      } else {
        labels[i] = next;
        parent.push(next);
        next++;
      }
    }
  }
  const comps = new Map<number, Comp>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l0 = labels[i]!;
      if (!l0) continue;
      const l = find(l0);
      labels[i] = l;
      const c = comps.get(l);
      if (!c) comps.set(l, { minX: x, minY: y, maxX: x, maxY: y, count: 1 });
      else {
        if (x < c.minX) c.minX = x;
        if (x > c.maxX) c.maxX = x;
        if (y < c.minY) c.minY = y;
        if (y > c.maxY) c.maxY = y;
        c.count++;
      }
    }
  }

  const minSide = 10;
  const maxSide = Math.min(w, h) / 3;
  const quads: Quad[] = [];
  for (const [label, c] of comps) {
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    if (bw < minSide || bh < minSide || bw > maxSide || bh > maxSide) continue;
    if (bw > 4 * bh || bh > 4 * bw) continue;
    if (c.count < 0.2 * bw * bh) continue;
    // Row extremes → exact outer pixel-boundary points → convex hull.
    const pts: Point[] = [];
    for (let y = c.minY; y <= c.maxY; y++) {
      let lo = -1;
      let hi = -1;
      const r = y * w;
      for (let x = c.minX; x <= c.maxX; x++) {
        if (labels[r + x] === label) {
          if (lo < 0) lo = x;
          hi = x;
        }
      }
      if (lo < 0) continue;
      pts.push({ x: lo, y }, { x: lo, y: y + 1 }, { x: hi + 1, y }, { x: hi + 1, y: y + 1 });
    }
    const hull = convexHull(pts);
    const quad = quadFromHull(hull);
    if (!quad) continue;
    const qa = polygonArea(quad);
    const ha = polygonArea(hull);
    if (qa < 0.88 * ha) continue;
    if (c.count < 0.3 * qa) continue;
    quads.push(quad);
  }
  return quads;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Andrew's monotone chain. Returns hull in counter-clockwise order (math sense). */
export function convexHull(points: Point[]): Point[] {
  const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Point[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Absolute polygon area. */
export function polygonArea(poly: readonly Point[]): number {
  return Math.abs(signedArea(poly));
}

/** Shoelace; positive = clockwise as seen on screen (y down). */
function signedArea(poly: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** Largest-ish inscribed quad of a convex hull: diameter pair + farthest point on each side. */
function quadFromHull(hull: Point[]): Quad | null {
  const n = hull.length;
  if (n < 4) return null;
  let ia = 0;
  let ic = 0;
  let bestD = -1;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = (hull[i]!.x - hull[j]!.x) ** 2 + (hull[i]!.y - hull[j]!.y) ** 2;
      if (d > bestD) {
        bestD = d;
        ia = i;
        ic = j;
      }
    }
  }
  const A = hull[ia]!;
  const C = hull[ic]!;
  let B: Point | null = null;
  let D: Point | null = null;
  let bPos = 0;
  let bNeg = 0;
  for (const p of hull) {
    const s = cross(A, C, p);
    if (s > bPos) {
      bPos = s;
      B = p;
    } else if (s < bNeg) {
      bNeg = s;
      D = p;
    }
  }
  if (!B || !D) return null;
  let q: Quad = [A, B, C, D];
  if (signedArea(q) < 0) q = [A, D, C, B];
  // Sanity: no degenerate sides, no extreme angles.
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    if (Math.hypot(a.x - b.x, a.y - b.y) < 6) return null;
  }
  const sides = q.map((p, i) => Math.hypot(p.x - q[(i + 1) % 4]!.x, p.y - q[(i + 1) % 4]!.y));
  if (Math.max(...sides) > 3 * Math.min(...sides)) return null;
  return q;
}

// ───────────────────────── sub-pixel edge refinement ─────────────────────────

interface Line {
  /** Point on line. */
  p: Point;
  /** Unit direction. */
  d: Point;
}

/**
 * Refine each side of a (clockwise) quad by locating the dark→light transition along the outward
 * normal at several positions, fitting a line, and intersecting neighbours. Null if unreliable.
 */
export function refineQuad(gray: GrayImage, q: Quad): Quad | null {
  const sides = q.map((p, i) => Math.hypot(p.x - q[(i + 1) % 4]!.x, p.y - q[(i + 1) % 4]!.y));
  const module = (sides.reduce((a, b) => a + b, 0) / 4) / MARKER_GRID;
  if (module < 1.5) return null;
  const reach = Math.max(2, 0.45 * module);
  const lines: Line[] = [];
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    const len = sides[i]!;
    const dx = (b.x - a.x) / len;
    const dy = (b.y - a.y) / len;
    const nx = dy;
    const ny = -dx; // outward for clockwise (y-down) polygon
    const pts: Point[] = [];
    const N = 14;
    const step = Math.max(0.2, reach / 40);
    for (let k = 0; k < N; k++) {
      const t = 0.12 + (0.76 * k) / (N - 1);
      const cx = a.x + (b.x - a.x) * t;
      const cy = a.y + (b.y - a.y) * t;
      const prof: number[] = [];
      for (let s = -reach; s <= reach + 1e-9; s += step) prof.push(sampleBilinear(gray, cx + nx * s, cy + ny * s));
      const m = Math.max(2, Math.floor(prof.length * 0.2));
      let dark = 0;
      let light = 0;
      for (let j = 0; j < m; j++) {
        dark += prof[j]!;
        light += prof[prof.length - 1 - j]!;
      }
      dark /= m;
      light /= m;
      if (light - dark < 20) continue;
      const mid = (dark + light) / 2;
      // Crossing nearest to the initial edge position (s = 0).
      let bestS = Number.NaN;
      for (let j = 0; j + 1 < prof.length; j++) {
        const v0 = prof[j]!;
        const v1 = prof[j + 1]!;
        if (v0 < mid && v1 >= mid) {
          const s = -reach + step * (j + (mid - v0) / (v1 - v0));
          if (Number.isNaN(bestS) || Math.abs(s) < Math.abs(bestS)) bestS = s;
        }
      }
      if (Number.isNaN(bestS)) continue;
      pts.push({ x: cx + nx * bestS, y: cy + ny * bestS });
    }
    const line = fitLineRobust(pts);
    if (!line) return null;
    lines.push(line);
  }
  const out: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const p = intersect(lines[(i + 3) % 4]!, lines[i]!);
    if (!p) return null;
    if (Math.hypot(p.x - q[i]!.x, p.y - q[i]!.y) > 0.6 * module + 1.5) return null;
    out.push(p);
  }
  return out as Quad;
}

function fitLine(pts: readonly Point[]): Line | null {
  if (pts.length < 2) return null;
  const c = centroid(pts);
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of pts) {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: c, d: { x: Math.cos(theta), y: Math.sin(theta) } };
}

function fitLineRobust(pts: Point[]): Line | null {
  if (pts.length < 5) return null;
  let line = fitLine(pts);
  for (let iter = 0; iter < 2 && line; iter++) {
    const l = line;
    const res = pts.map((p) => Math.abs((p.x - l.p.x) * l.d.y - (p.y - l.p.y) * l.d.x));
    const sorted = res.slice().sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)]!;
    const keep = pts.filter((_, i) => res[i]! <= Math.max(0.5, 2.5 * med));
    if (keep.length < 4) return null;
    line = fitLine(keep);
  }
  return line;
}

function intersect(l1: Line, l2: Line): Point | null {
  const det = l1.d.x * l2.d.y - l1.d.y * l2.d.x;
  if (Math.abs(det) < 1e-6) return null;
  const t = ((l2.p.x - l1.p.x) * l2.d.y - (l2.p.y - l1.p.y) * l2.d.x) / det;
  return { x: l1.p.x + t * l1.d.x, y: l1.p.y + t * l1.d.y };
}

// ───────────────────────── decoding ─────────────────────────

const UNIT: Quad = [
  { x: 0, y: 0 },
  { x: MARKER_GRID, y: 0 },
  { x: MARKER_GRID, y: MARKER_GRID },
  { x: 0, y: MARKER_GRID },
];

/** Mean intensity of each of the 6×6 modules (central 50% of each module). */
function sampleModules(gray: GrayImage, q: Quad): number[] {
  const H = solveHomography(UNIT, q);
  const vals: number[] = [];
  const offs = [0.3, 0.5, 0.7];
  for (let r = 0; r < MARKER_GRID; r++) {
    for (let c = 0; c < MARKER_GRID; c++) {
      let s = 0;
      for (const oy of offs) {
        for (const ox of offs) {
          const p = apply(H, c + ox, r + oy);
          s += sampleBilinear(gray, p.x, p.y);
        }
      }
      vals.push(s / 9);
    }
  }
  return vals;
}

/** Decode a clockwise quad as one of the dictionary markers, trying all four rotations. */
export function decodeQuad(gray: GrayImage, q: Quad): DetectedMarker | null {
  const vals = sampleModules(gray, q);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  if (hi - lo < 25) return null;
  const t = otsuFromValues(vals);
  const white = vals.map((v) => (Math.round(v) > t ? 1 : 0));
  let borderErr = 0;
  for (let r = 0; r < MARKER_GRID; r++) {
    for (let c = 0; c < MARKER_GRID; c++) {
      if ((r === 0 || c === 0 || r === MARKER_GRID - 1 || c === MARKER_GRID - 1) && white[r * MARKER_GRID + c]) borderErr++;
    }
  }
  if (borderErr > 1) return null;
  // bits[r][c] as seen with q[0] as top-left.
  const bit = (r: number, c: number): number => white[(r + 1) * MARKER_GRID + (c + 1)]!;
  let best: { id: number; rot: number; ham: number } | null = null;
  for (let rot = 0; rot < 4; rot++) {
    for (let id = 0; id < ARUCO_4X4_50.length; id++) {
      const ref = ARUCO_4X4_50[id]!;
      let ham = 0;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          // Marker canonical (r, c) seen in the image grid after `rot` clockwise quarter-turns.
          const [ir, ic] = rotRC(r, c, rot);
          if (ref[r]![c] !== bit(ir, ic)) ham++;
        }
      }
      if (!best || ham < best.ham) best = { id, rot, ham };
    }
  }
  if (!best || best.ham + borderErr > 1) return null;
  // Canonical TL of the marker sits at image-grid corner rotated by `rot`.
  const corners = [0, 1, 2, 3].map((k) => q[(k + best.rot) % 4]!) as Quad;
  const sides = corners.map((p, i) => Math.hypot(p.x - corners[(i + 1) % 4]!.x, p.y - corners[(i + 1) % 4]!.y));
  return { id: best.id, corners, hamming: best.ham, size: sides.reduce((a, b) => a + b, 0) / 4 };
}

/**
 * Where canonical bit (r, c) appears in the image grid (q[0] = image-grid top-left) when the
 * marker's canonical TL is at image corner q[rot]. Corners are clockwise, so canonical
 * (row, col) → corner indices advance by `rot`.
 */
function rotRC(r: number, c: number, rot: number): [number, number] {
  switch (rot & 3) {
    case 0:
      return [r, c];
    case 1:
      // canonical TL at image TR: canonical row axis runs right→left along image columns.
      return [c, 3 - r];
    case 2:
      return [3 - r, 3 - c];
    default:
      return [3 - c, r];
  }
}
