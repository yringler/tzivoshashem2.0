/**
 * Kids web UI build: esbuild bundles web/src/main.tsx (Preact, automatic JSX) → web/dist/app.js, copies the
 * static files, self-hosts Rubik (Hebrew + Latin, 400/700, from @fontsource/rubik) as dist/fonts/*.woff2 +
 * fonts.css, and writes the manifest's SVG icon from the icon module. Fails if app.js is over the gzip budget.
 *   pnpm -F @th/kids-app build
 */
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { iconBody } from './src/icons/icons.js';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const require = createRequire(import.meta.url);

/** design §5.4: Rubik for Hebrew and English labels; subset to Hebrew + Latin. */
const FACES = [
  { subset: 'hebrew', weight: 400 },
  { subset: 'hebrew', weight: 700 },
  { subset: 'latin', weight: 400 },
  { subset: 'latin', weight: 700 },
] as const;

async function fonts(): Promise<void> {
  await mkdir(join(dist, 'fonts'), { recursive: true });
  const css: string[] = [];
  for (const f of FACES) {
    const file = `rubik-${f.subset}-${f.weight}-normal.woff2`;
    await copyFile(require.resolve(`@fontsource/rubik/files/${file}`), join(dist, 'fonts', file));
    const subsetCss = await readFile(require.resolve(`@fontsource/rubik/${f.subset}-${f.weight}.css`), 'utf8');
    const range = /unicode-range:\s*([^;]+);/.exec(subsetCss)?.[1]?.trim();
    css.push(
      `@font-face { font-family: 'Rubik'; font-style: normal; font-display: swap; font-weight: ${f.weight}; src: url(/fonts/${file}) format('woff2');${range ? ` unicode-range: ${range};` : ''} }`,
    );
  }
  await writeFile(join(dist, 'fonts', 'fonts.css'), `${css.join('\n')}\n`);
}

/** App icon for the manifest and the tab: the big star on cream (from the icon module). */
export function appIconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="512" height="512"><rect width="64" height="64" rx="14" fill="#FFF8EC"/><g transform="translate(6 6) scale(.8125)" fill="none" stroke="#2D2A4A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${iconBody('star-big')}</g></svg>\n`;
}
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
  await copyFile(join(here, 'stats.js'), join(dist, 'stats.js'));
  await copyFile(join(here, 'manifest.webmanifest'), join(dist, 'manifest.webmanifest'));
  await writeFile(join(dist, 'icon.svg'), appIconSvg());
  await fonts();
  const gzipBytes = gzipSync(await readFile(join(dist, 'app.js'))).length;
  if (gzipBytes > APP_JS_GZIP_BUDGET) throw new Error(`app.js is ${gzipBytes} bytes gzipped, over the ${APP_JS_GZIP_BUDGET} budget`);
  return { gzipBytes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { gzipBytes } = await buildKidsWeb({ minify: !process.argv.includes('--dev') });
  console.log(`kids web: built ${dist} (app.js ${(gzipBytes / 1024).toFixed(1)} KB gzipped)`);
}
