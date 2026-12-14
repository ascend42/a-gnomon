import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __GNOMON_PREVIEW__: 'false' },
  test: {
    globals: true,
    include: ['test/**/*.test.ts'],
    // The GUI prints times in the reader's LOCAL zone ("today", HH:MM, or a date), and the tests use fixed UTC
    // instants. Unpinned, a zone far from UTC puts two instants of one UTC day on different local days: in JST
    // (UTC+9) board-open, send-word-teach and voice-ladder failed on the founder's Mac while CI (UTC) passed. A test
    // that is about zones sets process.env.TZ itself and restores it (board-turn.test.ts).
    env: { TZ: 'UTC' },
  },
});
