import { defineConfig } from 'vitest/config';

// Local dry runs only; never part of `pnpm test` / CI.
export default defineConfig({
  test: {
    include: ['scripts/dev/*.dryrun.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
