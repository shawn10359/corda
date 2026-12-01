import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Ensure nested node_modules (e.g. under `apps/*`) don't create multiple
  // copies of Solana libs during tests, which would break vi.mock (mocks only
  // patch one copy).
  resolve: {
    dedupe: ['@solana/web3.js', '@anchor-lang/core', 'bn.js'],
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 1_000_000,
    hookTimeout: 60_000,
    // Files are mutually isolated — each builds its own context around a randomly
    // derived vault, mints, and token accounts — so they run concurrently against the
    // shared validator. The one shared resource is the payer wallet that funds each
    // file's keypairs; if parallel runs flake on funding, give each file its own payer.
    fileParallelism: true,
    reporters: ['default', ['junit', { suiteName: 'anchor', classname: 'anchor' }]],
    outputFile: {
      junit: 'target/test-results/anchor/results.xml',
    },
  },
});
