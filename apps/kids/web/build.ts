/**
 * Kids web UI build: esbuild bundles web/src/main.tsx (Preact, automatic JSX) → web/dist/app.js and copies the
 * static files. Fails if app.js is over the gzip budget.
 *   pnpm -F @th/kids-app build
 */
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
/** docs/KIDS_APP_PLAN.md §3.1 */
export const APP_JS_GZIP_BUDGET = 130 * 1024;

export async function buildKidsWeb(opts: { minify?: boolean } = {}): Promise<{ gzipBytes: number }> {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await build({
    entryPoints: [join(here, 'src', 'main.tsx')],
    outfile: join(dist, 'app.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022', 'safari16'],
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify: opts.minify ?? true,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  await copyFile(join(here, 'index.html'), join(dist, 'index.html'));
  await copyFile(join(here, 'style.css'), join(dist, 'style.css'));
  const gzipBytes = gzipSync(await readFile(join(dist, 'app.js'))).length;
  if (gzipBytes > APP_JS_GZIP_BUDGET) throw new Error(`app.js is ${gzipBytes} bytes gzipped, over the ${APP_JS_GZIP_BUDGET} budget`);
  return { gzipBytes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { gzipBytes } = await buildKidsWeb({ minify: !process.argv.includes('--dev') });
  console.log(`kids web: built ${dist} (app.js ${(gzipBytes / 1024).toFixed(1)} KB gzipped)`);
}
