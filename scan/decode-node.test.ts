import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode as encodePng } from 'fast-png';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { applyOrientation, decodeImageBytes, decodeImageFile, readExifOrientation, sniffImageKind } from './decode-node.js';
import type { RgbaImage } from '../core/layout.js';

/** 4×2 test image: distinct gray levels so orientation is checkable. */
function testRgba(): RgbaImage {
  const w = 4;
  const h = 2;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = i * 30;
    data[i * 4 + 1] = i * 30;
    data[i * 4 + 2] = i * 30;
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}

/** Insert an APP1/Exif segment with only an Orientation tag right after SOI. */
function withExifOrientation(jpg: Uint8Array, orientation: number): Uint8Array {
  // TIFF header (big-endian) + IFD with one entry.
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = payload.length + 2;
  const seg = [0xff, 0xe1, len >> 8, len & 0xff, ...payload];
  const out = new Uint8Array(jpg.length + seg.length);
  out.set(jpg.subarray(0, 2), 0);
  out.set(seg, 2);
  out.set(jpg.subarray(2), 2 + seg.length);
  return out;
}

describe('decode-node', () => {
  it('sniffs formats by magic bytes', () => {
    expect(sniffImageKind(new Uint8Array([0xff, 0xd8, 0xff]))).toBe('jpeg');
    expect(sniffImageKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe('png');
    expect(sniffImageKind(new TextEncoder().encode('%PDF-1.7'))).toBe('pdf');
    expect(sniffImageKind(new TextEncoder().encode('\0\0\0\x18ftypheic\0\0'))).toBe('heic');
  });

  it('rejects HEIC and unknown formats with clear messages', async () => {
    await expect(decodeImageBytes(new TextEncoder().encode('\0\0\0\x18ftypheic\0\0\0\0'), 'IMG_1.HEIC')).rejects.toThrow(/HEIC.*not supported/);
    await expect(decodeImageBytes(new Uint8Array([1, 2, 3, 4]), 'x.bin')).rejects.toThrow(/unrecognised image format/);
  });

  it('decodes JPEG files and applies EXIF orientation', async () => {
    const big: RgbaImage = { width: 64, height: 32, data: new Uint8ClampedArray(64 * 32 * 4).fill(255) };
    for (let y = 0; y < 32; y++) for (let x = 0; x < 16; x++) big.data.fill(0, (y * 64 + x) * 4, (y * 64 + x) * 4 + 3); // black left quarter
    const jpg = new Uint8Array(jpeg.encode({ width: 64, height: 32, data: big.data }, 95).data);
    const dir = await mkdtemp(join(tmpdir(), 'scan-decode-'));
    await writeFile(join(dir, 'a.jpg'), jpg);
    const [plain] = await decodeImageFile(join(dir, 'a.jpg'));
    expect(plain!.width).toBe(64);
    expect(plain!.data[(16 * 64 + 2) * 4]!).toBeLessThan(40);

    const rotated = withExifOrientation(jpg, 6);
    expect(readExifOrientation(rotated)).toBe(6);
    const [r] = await decodeImageBytes(rotated);
    expect(r!.width).toBe(32);
    expect(r!.height).toBe(64);
    // Orientation 6 = rotate 90° clockwise: the black left strip becomes the top strip.
    expect(r!.data[(2 * 32 + 16) * 4]!).toBeLessThan(40);
    expect(r!.data[(60 * 32 + 16) * 4]!).toBeGreaterThan(200);
  });

  it('applyOrientation handles all 8 EXIF values consistently', () => {
    const img = testRgba();
    const px = (im: RgbaImage, x: number, y: number): number => im.data[(y * im.width + x) * 4]!;
    expect(px(applyOrientation(img, 3), 0, 0)).toBe(px(img, 3, 1));
    expect(px(applyOrientation(img, 2), 0, 0)).toBe(px(img, 3, 0));
    expect(px(applyOrientation(img, 4), 0, 0)).toBe(px(img, 0, 1));
    const o6 = applyOrientation(img, 6);
    expect([o6.width, o6.height]).toEqual([2, 4]);
    expect(px(o6, 1, 0)).toBe(px(img, 0, 0));
    const o8 = applyOrientation(img, 8);
    expect(px(o8, 0, 3)).toBe(px(img, 0, 0));
    const o5 = applyOrientation(img, 5);
    expect(px(o5, 1, 3)).toBe(px(img, 3, 1));
    const o7 = applyOrientation(img, 7);
    expect(px(o7, 1, 3)).toBe(px(img, 0, 0));
  });

  it('decodes PNG in gray / gray+alpha / RGB / RGBA / 16-bit / 1-bit / palette', async () => {
    const w = 3;
    const h = 2;
    const cases: { name: string; png: Uint8Array; expectFirst: number }[] = [
      { name: 'gray8', png: encodePng({ width: w, height: h, data: new Uint8Array([10, 20, 30, 40, 50, 60]), channels: 1, depth: 8 }), expectFirst: 10 },
      { name: 'ga8', png: encodePng({ width: w, height: h, data: new Uint8Array([0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), channels: 2, depth: 8 }), expectFirst: 0 },
      { name: 'rgb8', png: encodePng({ width: w, height: h, data: new Uint8Array(18).fill(200), channels: 3, depth: 8 }), expectFirst: 200 },
      { name: 'rgba8', png: encodePng({ width: w, height: h, data: new Uint8Array(24).fill(100), channels: 4, depth: 8 }), expectFirst: Math.round((100 * 100 + 255 * 155) / 255) },
      { name: 'gray16', png: encodePng({ width: w, height: h, data: new Uint16Array([65535, 0, 0, 0, 0, 0]), channels: 1, depth: 16 }), expectFirst: 255 },
      { name: 'gray1', png: encodePng({ width: w, height: h, data: new Uint8Array([0b10100000, 0b01000000]), channels: 1, depth: 1 }), expectFirst: 255 },
      {
        name: 'palette',
        png: encodePng({ width: w, height: h, data: new Uint8Array([1, 0, 1, 0, 1, 0]), channels: 1, depth: 8, palette: [[0, 0, 0], [250, 0, 0]] }),
        expectFirst: 250,
      },
    ];
    for (const c of cases) {
      const [img] = await decodeImageBytes(c.png, c.name);
      expect(img!.width, c.name).toBe(w);
      expect(img!.height, c.name).toBe(h);
      expect(Math.abs(img!.data[0]! - c.expectFirst), c.name).toBeLessThanOrEqual(1);
      expect(img!.data[3], c.name).toBe(255);
    }
    // 1-bit unpacking: row 0 = 1,0,1 ; row 1 = 0,1,0.
    const [b1] = await decodeImageBytes(cases[5]!.png);
    expect([0, 1, 2, 3, 4, 5].map((i) => b1!.data[i * 4])).toEqual([255, 0, 255, 0, 255, 0]);
  });
});
