/**
 * Portable PNG encoding (Node, Workers, browser) via fast-png. No Node APIs.
 */
import { encode } from 'fast-png';
import type { GrayImage } from '../core/layout.js';

/** Encode an 8-bit grayscale image as a PNG. */
export function encodeGrayPng(img: GrayImage): Uint8Array {
  if (img.data.length !== img.width * img.height) {
    throw new RangeError(`GrayImage data length ${img.data.length} != ${img.width}x${img.height}`);
  }
  return encode({ width: img.width, height: img.height, data: img.data, channels: 1, depth: 8 });
}

/** `data:image/png;base64,…` URL for a grayscale image (for HTML reports / the web UI). */
export function grayPngDataUrl(img: GrayImage): string {
  return `data:image/png;base64,${bytesToBase64(encodeGrayPng(img))}`;
}

/** Portable base64 (no Buffer): works in Node 22, Workers and browsers. */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/^data:[^,]*,/, '').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
