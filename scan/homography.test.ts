import { describe, expect, it } from 'vitest';
import { apply, invert, multiply, solveAffine, solveHomography, warpToPage, type Mat3 } from './homography.js';
import { makeRng } from './testing/synth.js';
import type { Point } from './image.js';

const close = (a: Point, b: Point, tol: number): void => {
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(tol);
};

describe('homography', () => {
  it('4-point DLT maps the points exactly and round-trips through invert', () => {
    const rng = makeRng(1);
    for (let trial = 0; trial < 50; trial++) {
      const src: Point[] = [
        { x: 0, y: 0 },
        { x: 215.9, y: 0 },
        { x: 215.9, y: 279.4 },
        { x: 0, y: 279.4 },
      ];
      const dst = src.map((p) => ({ x: p.x * 10 + rng.range(-300, 300) + 500, y: p.y * 10 + rng.range(-300, 300) + 500 }));
      const H = solveHomography(src, dst);
      src.forEach((p, i) => close(apply(H, p.x, p.y), dst[i]!, 1e-6));
      const Hi = invert(H);
      for (let k = 0; k < 10; k++) {
        const p = { x: rng.range(0, 215.9), y: rng.range(0, 279.4) };
        const q = apply(H, p.x, p.y);
        close(apply(Hi, q.x, q.y), p, 1e-6);
      }
      const I = multiply(H, Hi);
      const n = I[8];
      [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => expect(I[i]! / n).toBeCloseTo(v, 9));
    }
  });

  it('least squares over many noisy points recovers the true homography', () => {
    const rng = makeRng(2);
    const Htrue: Mat3 = [9.5, 1.2, 300, -0.8, 10.4, 250, 0.0004, -0.0002, 1];
    const src: Point[] = [];
    for (let i = 0; i < 16; i++) src.push({ x: rng.range(0, 216), y: rng.range(0, 280) });
    const dst = src.map((p) => {
      const q = apply(Htrue, p.x, p.y);
      return { x: q.x + rng.gauss() * 0.3, y: q.y + rng.gauss() * 0.3 };
    });
    const H = solveHomography(src, dst);
    for (let k = 0; k < 20; k++) {
      const p = { x: rng.range(0, 216), y: rng.range(0, 280) };
      close(apply(H, p.x, p.y), apply(Htrue, p.x, p.y), 1);
    }
  });

  it('affine fit is exact for affine data', () => {
    const A: Mat3 = [2, 0.3, 10, -0.2, 1.7, 5, 0, 0, 1];
    const src = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 3, y: 7 },
      { x: 9, y: 9 },
    ];
    const H = solveAffine(src, src.map((p) => apply(A, p.x, p.y)));
    for (const p of [{ x: 50, y: -20 }, { x: 1, y: 2 }]) close(apply(H, p.x, p.y), apply(A, p.x, p.y), 1e-9);
  });

  it('warpToPage samples the source through H', () => {
    // Source: 200×100 horizontal gradient; page of 20×10 mm mapped 10 px/mm with an offset.
    const w = 200;
    const h = 100;
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = x;
    const H: Mat3 = [10, 0, 0, 0, 10, 0, 0, 0, 1];
    const out = warpToPage({ width: w, height: h, data }, H, { w: 20, h: 10 }, 5);
    expect(out.width).toBe(100);
    expect(out.height).toBe(50);
    // Output pixel u covers page x = (u+0.5)/5 mm → source x = 2u+1 (continuous) → value ≈ 2u+0.5.
    for (const u of [0, 10, 50, 99]) expect(Math.abs(out.data[20 * 100 + u]! - (2 * u + 0.5))).toBeLessThanOrEqual(1);
  });
});
