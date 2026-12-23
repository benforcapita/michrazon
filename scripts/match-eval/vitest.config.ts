import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['scripts/match-eval/replay.eval.ts'], environment: 'node' },
});
