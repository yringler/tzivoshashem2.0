import { existsSync, readFileSync } from 'node:fs';

/** Minimal .env loader (KEY=VALUE, # comments, optional quotes). Never overrides real env. */
export function loadDotEnv(path = '.env'): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith('#')) continue;
    const [, k, raw] = m;
    if (!k || process.env[k] !== undefined) continue;
    process.env[k] = (raw ?? '').replace(/^(['"])(.*)\1$/, '$2');
  }
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} (set it in the environment or .env)`);
  return v;
}
