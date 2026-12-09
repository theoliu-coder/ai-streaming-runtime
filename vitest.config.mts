import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'apps/server/**/*.test.ts',
      'apps/playground/src/streaming/**/*.test.ts',
      'apps/playground/src/runtime/**/*.test.ts',
      'apps/playground/src/session/**/*.test.ts',
    ],
  },
});
