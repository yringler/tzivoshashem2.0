import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/{worker,web,shared}/**/*.test.ts', 'apps/cli/src/**/*.test.ts', 'apps/relay/src/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
