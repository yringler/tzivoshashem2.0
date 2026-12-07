/**
 * Node only: @font-face CSS with the Noto fonts embedded as base64 data URLs (hebrew + latin, 400 & 700),
 * so the rendered HTML/PDF never depends on system fonts or the network.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

interface Face {
  family: string;
  pkg: string;
  /** Subset name in the fontsource file names and CSS. */
  subset: string;
  weight: 400 | 700;
}

const FACES: Face[] = [
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'hebrew', weight: 400 },
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'hebrew', weight: 700 },
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'latin', weight: 400 },
  { family: 'Noto Sans Hebrew', pkg: '@fontsource/noto-sans-hebrew', subset: 'latin', weight: 700 },
  { family: 'Noto Sans', pkg: '@fontsource/noto-sans', subset: 'latin', weight: 400 },
  { family: 'Noto Sans', pkg: '@fontsource/noto-sans', subset: 'latin', weight: 700 },
];

/** unicode-range of a subset, read from the package's own per-subset CSS. */
function unicodeRange(pkg: string, subset: string, weight: number): string | null {
  const css = readFileSync(require.resolve(`${pkg}/${subset}-${weight}.css`), 'utf8');
  return /unicode-range:\s*([^;]+);/.exec(css)?.[1]?.trim() ?? null;
}

let cached: string | null = null;

export function embeddedFontCss(): string {
  if (cached !== null) return cached;
  const blocks = FACES.map((f) => {
    const stem = f.pkg.split('/')[1] ?? '';
    const file = require.resolve(`${f.pkg}/files/${stem}-${f.subset}-${f.weight}-normal.woff2`);
    const b64 = readFileSync(file).toString('base64');
    const range = unicodeRange(f.pkg, f.subset, f.weight);
    return `@font-face { font-family: '${f.family}'; font-style: normal; font-display: block; font-weight: ${f.weight};
  src: url(data:font/woff2;base64,${b64}) format('woff2');${range ? `\n  unicode-range: ${range};` : ''} }`;
  });
  cached = blocks.join('\n');
  return cached;
}
