/** Node only: layouts stored as `<dir>/<layoutHash>.json` (the scanner looks them up by the QR's hash). */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SheetLayout } from '../core/layout.js';

const SAFE_HASH = /^[0-9a-zA-Z_-]{1,128}$/;

function pathFor(hash: string, dir: string): string {
  if (!SAFE_HASH.test(hash)) throw new Error(`invalid layout hash "${hash}"`);
  return join(dir, `${hash}.json`);
}

export async function saveLayout(layout: SheetLayout, dir = 'layouts'): Promise<string> {
  const path = pathFor(layout.layoutHash, dir);
  await mkdir(dir, { recursive: true });
  await writeFile(path, `${JSON.stringify(layout, null, 1)}\n`, 'utf8');
  return path;
}

export async function loadLayout(hash: string, dir = 'layouts'): Promise<SheetLayout | null> {
  let text: string;
  try {
    text = await readFile(pathFor(hash, dir), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const o = JSON.parse(text) as SheetLayout;
  if (o.layoutHash !== hash) throw new Error(`layout file for ${hash} contains ${o.layoutHash}`);
  return o;
}
