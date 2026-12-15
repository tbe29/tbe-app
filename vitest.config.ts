import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: {
    __MYLIFE_ENABLE_TEST_HARNESS__: false,
  },
  test: {
    include: ['tests/**/*.test.mjs', 'tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 30_000,
  },
})
