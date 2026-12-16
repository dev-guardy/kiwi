import { defineConfig } from 'vitest/config';

// The end-to-end run: slow, needs PostgreSQL, kept out of `pnpm test`.
// The scenario is one story told in steps, so its steps run in order and stop at the first that fails.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.e2e.ts'],
    // The scenario's documents and its stub model are Korean.
    env: { CONTENT_LANG: 'ko' },
    testTimeout: 240_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    sequence: { concurrent: false },
    bail: 1,
  },
});
