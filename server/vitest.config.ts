import { defineConfig } from 'vitest/config';

// The fixtures of the unit tests are Korean documents, and the tests assert the words the
// pipeline writes into pages, so they run with the Korean content pack. What the English
// pack must hold is tested in test/content.test.ts, which reads both packs directly.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    env: { CONTENT_LANG: 'ko' },
    // Some read real files or put a database together: a second alone, and many times that beside everything else.
    testTimeout: 20_000,
  },
});
