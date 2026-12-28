import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
      exclude: [
        'node_modules/',
        'src/test/',        // test utilities, mocks, reporters — not production code
        '**/__tests__/**',  // the same, beside the code it tests
        '**/*.d.ts',        // type declarations only — no executable code
        '**/*.config.*',    // build/config files — not runtime logic
        '**/mockData',      // test fixture data — not production code
        'dist/'             // build artifacts — coverage of source, not output
      ],
      // Every file counts, also one that no test loads. vitest 4 has no setting `all`: only the files named here count.
      include: ['src/**/*.{ts,tsx}', 'scripts/**/*.mjs', '.github/scripts/**/*.mjs'],
      reportOnFailure: true,
      thresholds: {
        // About one point under what GitHub measured on 2026-12-28, when the files that no test loads
        // came into the figure: statements 78.1, branches 71.2, functions 74.2, lines 78.5.
        // The limit was 80 for each before, met only because those files were left out (88.5, 81.0,
        // 86.6 and 89.1 without them). No test was lost. Part of the gap is api-server.ts: tests start
        // it as its own process, which this figure does not see. Raise these when the figure rises,
        // and never lower them to let a change in. GoPMO 1.18.7.7.25.
        lines: 77,
        functions: 73,
        branches: 70,
        statements: 77
      }
    },
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['**/node_modules/**', 'dist', '.claude', '.asif'],
    testTimeout: 10000,
    hookTimeout: 10000,
    isolate: true,
    pool: 'threads'
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@core': path.resolve(__dirname, './src/core'),
      '@types': path.resolve(__dirname, './src/types'),
      '@utils': path.resolve(__dirname, './src/utils'),
      '@test': path.resolve(__dirname, './src/test'),
      // Mock @sentry/node for tests (not installed as dependency)
      '@sentry/node': path.resolve(__dirname, './src/test/mocks/sentry.ts'),
      // Mock @sentry/react for tests (not installed as dependency)
      '@sentry/react': path.resolve(__dirname, './src/test/mocks/sentry-react.ts')
    }
  }
});
