/**
 * Node-only: decode an image/PDF file into RGBA pages for scanPage().
 * JPEG (jpeg-js, EXIF orientation applied), PNG (fast-png: gray/GA/RGB/RGBA, 1–16 bit, palette),
 * PDF (rasterised with poppler's `pdftoppm` when installed; otherwise a clear error).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { convertIndexedToRgb, decode as decodePng, type DecodedPng } from 'fast-png';
import jpeg from 'jpeg-js';
import type { RgbaImage } from '../core/layout.js';

const execFileP = promisify(execFile);

/** DPI used when rasterising PDF pages (8 px/mm ≈ 203 dpi is what the scanner samples at). */
export const PDF_RENDER_DPI = 200;

export type ImageKind = 'jpeg' | 'png' | 'pdf' | 'heic' | 'webp' | 'unknown';

export function sniffImageKind(b: Uint8Array): ImageKind {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf';
  const ascii = (from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));
  if (b.length > 12 && ascii(4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif)$/.test(ascii(8, 12))) return 'heic';
  if (b.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return 'unknown';
}

/** Decode a .jpg/.jpeg/.png/.pdf file into one RGBA image per page. */
export async function decodeImageFile(path: string): Promise<RgbaImage[]> {
  const buf = new Uint8Array(await readFile(path));
  return decodeImageBytes(buf, path);
}

export async function decodeImageBytes(buf: Uint8Array, nameForErrors = 'image'): Promise<RgbaImage[]> {
  const kind = sniffImageKind(buf);
  switch (kind) {
    case 'jpeg':
      return [decodeJpeg(buf)];
    case 'png':
      return [decodePngToRgba(buf)];
    case 'pdf':
      return decodePdf(buf, nameForErrors);
    case 'heic':
      throw new Error(
        `${nameForErrors}: HEIC/HEIF photos are not supported — export it as JPEG (iPhone: Settings → Camera → Formats → "Most Compatible", or share/save as JPEG)`,
      );
    case 'webp':
      throw new Error(`${nameForErrors}: WebP is not supported — convert it to JPEG or PNG first`);
    default:
      throw new Error(`${nameForErrors}: unrecognised image format (expected JPEG, PNG or PDF)`);
  }
}

// ───────────────────────── JPEG ─────────────────────────

export function decodeJpeg(buf: Uint8Array): RgbaImage {
  const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 200, maxMemoryUsageInMB: 2048 });
  const rgba: RgbaImage = { width: img.width, height: img.height, data: img.data };
  return applyOrientation(rgba, readExifOrientation(buf));
}

/** EXIF Orientation tag (1..8) from a JPEG's APP1 segment; 1 if absent/unreadable. */
export function readExifOrientation(b: Uint8Array): number {
  try {
    let i = 2;
    while (i + 4 < b.length && b[i] === 0xff) {
      const marker = b[i + 1]!;
      const len = (b[i + 2]! << 8) | b[i + 3]!;
      if (marker === 0xda) break; // start of scan
      if (marker === 0xe1 && len >= 8) {
        const s = i + 4;
        if (b[s] === 0x45 && b[s + 1] === 0x78 && b[s + 2] === 0x69 && b[s + 3] === 0x66) {
          const t = s + 6; // TIFF header
          const le = b[t] === 0x49;
          const u16 = (o: number): number => (le ? b[t + o]! | (b[t + o + 1]! << 8) : (b[t + o]! << 8) | b[t + o + 1]!);
          const u32 = (o: number): number =>
            le
              ? (b[t + o]! | (b[t + o + 1]! << 8) | (b[t + o + 2]! << 16) | (b[t + o + 3]! << 24)) >>> 0
              : ((b[t + o]! << 24) | (b[t + o + 1]! << 16) | (b[t + o + 2]! << 8) | b[t + o + 3]!) >>> 0;
          const ifd = u32(4);
          const n = u16(ifd);
          for (let k = 0; k < n; k++) {
            const e = ifd + 2 + k * 12;
            if (u16(e) === 0x0112) {
              const v = u16(e + 8);
              return v >= 1 && v <= 8 ? v : 1;
            }
          }
        }
      }
      i += 2 + len;
    }
  } catch {
    /* malformed EXIF: ignore */
  }
  return 1;
}

/** Apply an EXIF orientation so the image is displayed upright. */
export function applyOrientation(img: RgbaImage, orientation: number): RgbaImage {
  if (orientation <= 1 || orientation > 8) return img;
  const { width: w, height: h, data } = img;
  const swap = orientation >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let X: number;
      let Y: number;
      switch (orientation) {
        case 2: X = w - 1 - x; Y = y; break;
        case 3: X = w - 1 - x; Y = h - 1 - y; break;
        case 4: X = x; Y = h - 1 - y; break;
        case 5: X = y; Y = x; break;
        case 6: X = h - 1 - y; Y = x; break;
        case 7: X = h - 1 - y; Y = w - 1 - x; break;
        default: X = y; Y = w - 1 - x; break; // 8
      }
      const si = (y * w + x) * 4;
      const di = (Y * W + X) * 4;
      out[di] = data[si]!;
      out[di + 1] = data[si + 1]!;
      out[di + 2] = data[si + 2]!;
      out[di + 3] = data[si + 3]!;
    }
  }
  return { width: W, height: H, data: out };
}

// ───────────────────────── PNG ─────────────────────────

export function decodePngToRgba(buf: Uint8Array): RgbaImage {
  const png: DecodedPng = decodePng(buf);
  const { width: w, height: h } = png;
  const n = w * h;
  const out = new Uint8ClampedArray(n * 4);
  if (png.palette) {
    const rgb = convertIndexedToRgb(png);
    const ch = rgb.length / n;
    for (let i = 0; i < n; i++) {
      out[i * 4] = rgb[i * ch]!;
      out[i * 4 + 1] = rgb[i * ch + 1]!;
      out[i * 4 + 2] = rgb[i * ch + 2]!;
      out[i * 4 + 3] = ch === 4 ? rgb[i * ch + 3]! : 255;
    }
    return { width: w, height: h, data: out };
  }
  const ch = png.channels;
  const depth = png.depth;
  // Sample accessor normalised to 0..255, handling packed (<8 bit) and 16-bit data.
  let get: (i: number) => number;
  if (depth === 8) {
    const d = png.data;
    get = (i) => d[i]!;
  } else if (depth === 16) {
    const d = png.data;
    get = (i) => d[i]! >> 8;
  } else {
    const d = png.data;
    const rowBytes = Math.ceil((w * ch * depth) / 8);
    const max = (1 << depth) - 1;
    const perRow = w * ch;
    get = (i) => {
      const y = Math.floor(i / perRow);
      const k = i - y * perRow;
      const bit = k * depth;
      const byte = d[y * rowBytes + (bit >> 3)]!;
      const v = (byte >> (8 - depth - (bit & 7))) & max;
      return Math.round((v * 255) / max);
    };
  }
  for (let p = 0; p < n; p++) {
    const s = p * ch;
    let r: number;
    let g: number;
    let b: number;
    let a = 255;
    if (ch === 1 || ch === 2) {
      r = g = b = get(s);
      if (ch === 2) a = get(s + 1);
    } else {
      r = get(s);
      g = get(s + 1);
      b = get(s + 2);
      if (ch === 4) a = get(s + 3);
    }
    // Composite transparency onto white paper.
    if (a < 255) {
      r = (r * a + 255 * (255 - a)) / 255;
      g = (g * a + 255 * (255 - a)) / 255;
      b = (b * a + 255 * (255 - a)) / 255;
    }
    out[p * 4] = r;
    out[p * 4 + 1] = g;
    out[p * 4 + 2] = b;
    out[p * 4 + 3] = 255;
  }
  return { width: w, height: h, data: out };
}

// ───────────────────────── PDF ─────────────────────────

async function decodePdf(buf: Uint8Array, name: string): Promise<RgbaImage[]> {
  const dir = await mkdtemp(join(tmpdir(), 'th-scan-pdf-'));
  try {
    const input = join(dir, 'in.pdf');
    await writeFile(input, buf);
    try {
      await execFileP('pdftoppm', ['-r', String(PDF_RENDER_DPI), '-png', input, join(dir, 'page')], { maxBuffer: 1 << 20 });
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (code === 'ENOENT') {
        throw new Error(
          `${name}: PDF input needs poppler's "pdftoppm" (apt install poppler-utils / brew install poppler), which is not installed — or convert the PDF to PNG/JPEG first`,
        );
      }
      throw new Error(`${name}: could not rasterise PDF: ${(e as Error).message}`);
    }
    const files = (await readdir(dir)).filter((f) => f.startsWith('page') && f.endsWith('.png')).sort(byPageNumber);
    if (files.length === 0) throw new Error(`${name}: PDF has no pages`);
    const pages: RgbaImage[] = [];
    for (const f of files) pages.push(decodePngToRgba(new Uint8Array(await readFile(join(dir, f)))));
    return pages;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function byPageNumber(a: string, b: string): number {
  const n = (s: string): number => Number(/(\d+)\.png$/.exec(s)?.[1] ?? 0);
  return n(a) - n(b);
}
