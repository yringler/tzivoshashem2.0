#!/usr/bin/env -S npx tsx
/**
 * `th` CLI dispatcher. Each command lives in cli/commands/<name>.ts and exports
 * `run(args: string[]): Promise<number>` plus `summary: string`.
 */
import { redact } from '../core/client.js';
import { loadDotEnv } from './env.js';

const COMMANDS = ['children', 'week', 'mark', 'print', 'scan', 'scan-official'] as const;
type CommandName = (typeof COMMANDS)[number];

interface CommandModule {
  run(args: string[]): Promise<number>;
  summary: string;
}

const isCommand = (s: string | undefined): s is CommandName => COMMANDS.includes(s as CommandName);

async function main(argv: string[]): Promise<number> {
  loadDotEnv();
  const [name, ...rest] = argv;
  if (!isCommand(name)) {
    console.log('usage: th <command> [...]\n');
    for (const c of COMMANDS) {
      try {
        const mod = (await import(`./commands/${c}.js`)) as CommandModule;
        console.log(`  ${c.padEnd(14)} ${mod.summary}`);
      } catch {
        console.log(`  ${c.padEnd(14)} (not built yet)`);
      }
    }
    return name === undefined || name === '--help' || name === '-h' ? 0 : 1;
  }
  const mod = (await import(`./commands/${name}.js`)) as CommandModule;
  return mod.run(rest);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(redact(e instanceof Error ? e.message : String(e)));
    process.exit(1);
  },
);
