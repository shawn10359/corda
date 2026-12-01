import { defineConfig } from 'vitest/config';

// Separate from vite.config.js, whose browser shims (`process.env` defined as `{}`) break code
// running under Node.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    reporters: ['default', ['junit', { suiteName: 'curator-ui', classname: 'curator-ui' }]],
    outputFile: { junit: 'test-results/junit.xml' },
  },
});
