/**
 * Web UI build: esbuild bundles web/src/main.ts → web/dist/app.js, copies the static files, and
 * copies the Noto fonts (+ fonts.css) that the Worker's /print pages reference.
 *   pnpm build                      (or, in apps/sheets: pnpm exec tsx web/build.ts)
 */
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const require = createRequire(import.meta.url);

const FACES = [
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'hebrew', weight: 400 },
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'hebrew', weight: 700 },
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'latin', weight: 400 },
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'latin', weight: 700 },
  { family: 'Noto Sans', pkg: '@fontsource/noto-sans', subset: 'latin', weight: 400 },
  { family: 'Noto Sans', pkg: '@fontsource/noto-sans', subset: 'latin', weight: 700 },
] as const;

async function fonts(): Promise<void> {
  await mkdir(join(dist, 'fonts'), { recursive: true });
  const css: string[] = [];
  for (const f of FACES) {
    const stem = f.pkg.split('/')[1] ?? '';
    const file = `${stem}-${f.subset}-${f.weight}-normal.woff2`;
    await copyFile(require.resolve(`${f.pkg}/files/${file}`), join(dist, 'fonts', file));
    const subsetCss = await readFile(require.resolve(`${f.pkg}/${f.subset}-${f.weight}.css`), 'utf8');
    const range = /unicode-range:\s*([^;]+);/.exec(subsetCss)?.[1]?.trim();
    css.push(
      `@font-face { font-family: '${f.family}'; font-style: normal; font-display: block; font-weight: ${f.weight}; src: url(/fonts/${file}) format('woff2');${range ? ` unicode-range: ${range};` : ''} }`,
    );
  }
  await writeFile(join(dist, 'fonts', 'fonts.css'), `${css.join('\n')}\n`);
}

export async function buildWeb(opts: { minify?: boolean } = {}): Promise<void> {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await build({
    entryPoints: [join(here, 'src', 'main.ts')],
    outfile: join(dist, 'app.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022', 'safari16'],
    minify: opts.minify ?? true,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  await copyFile(join(here, 'index.html'), join(dist, 'index.html'));
  await copyFile(join(here, 'style.css'), join(dist, 'style.css'));
  await copyFile(join(here, 'stats.js'), join(dist, 'stats.js'));
  await fonts();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildWeb({ minify: !process.argv.includes('--dev') });
  console.log(`web: built ${dist}`);
}
