import { defineConfig } from 'vitest/config';
import path from 'node:path';

// v8 instrumentation slows the real-tree architecture scans past the 5s default.
const coverageRun = process.argv.includes('--coverage');

export default defineConfig({
  test: {
    ...(coverageRun ? { testTimeout: 30_000 } : {}),
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reportOnFailure: true,
      reportsDirectory: 'coverage',
      reporter: ['text-summary', 'json-summary', 'html'],
      // Measure source that tests could reach, not the files that are never imported:
      // `all`-style inclusion makes untested files count against their area.
      include: ['apps/*/{main,renderer,preload,shared}/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts', '**/node_modules/**', '**/out/**', '**/dist/**', 'apps/*/resources/**'],
      thresholds: {
        // Ratchet: each area sits 3 points below its measured value (2026-11-12) so a regression
        // fails CI while routine churn does not. Raise a number when its area improves; never lower one.
        // Measured: `npm run test:coverage` prints the per-area table (tool/ci/coverage-report.mjs).
        // Vitest checks files matched by an area glob against that area only, so the repo-wide
        // floor is enforced by tool/ci/coverage-report.mjs (COVERAGE_FLOOR), not here.
        'apps/cast/**': { lines: 63, statements: 60, functions: 55, branches: 53 },
        'apps/chord/**': { lines: 80, statements: 78, functions: 70, branches: 70 },
        'apps/cloud/**': { lines: 78, statements: 77, functions: 72, branches: 73 },
        'apps/flux/**': { lines: 70, statements: 68, functions: 63, branches: 65 },
        'apps/soundboard/**': { lines: 88, statements: 83, functions: 83, branches: 79 },
        'apps/stream/**': { lines: 71, statements: 66, functions: 58, branches: 64 },
        'packages/stream-host/**': { lines: 71, statements: 66, functions: 58, branches: 64 },
        'packages/stream-model/**': { lines: 71, statements: 66, functions: 58, branches: 64 },
        'packages/stream-studio/**': { lines: 71, statements: 66, functions: 58, branches: 64 },
        'packages/automation/**': { lines: 83, statements: 80, functions: 93, branches: 75 },
        'packages/canvas/**': { lines: 75, statements: 71, functions: 69, branches: 61 },
        'packages/commands/**': { lines: 97, statements: 97, functions: 97, branches: 94 },
        'packages/composition/**': { lines: 89, statements: 86, functions: 90, branches: 74 },
        'packages/desktop/**': { lines: 86, statements: 82, functions: 65, branches: 83 },
        'packages/engine/**': { lines: 74, statements: 72, functions: 64, branches: 63 },
        'packages/kernel/**': { lines: 97, statements: 97, functions: 97, branches: 97 },
        'packages/markers/**': { lines: 93, statements: 93, functions: 97, branches: 85 },
        'packages/persistence-sqlite/**': { lines: 86, statements: 84, functions: 91, branches: 65 },
        'packages/photo-imaging/**': { lines: 91, statements: 90, functions: 91, branches: 81 },
        'packages/photo-library/**': { lines: 91, statements: 89, functions: 90, branches: 79 },
        'packages/photo-model/**': { lines: 97, statements: 97, functions: 97, branches: 97 },
        'packages/playback/**': { lines: 83, statements: 80, functions: 94, branches: 65 },
        'packages/protocol/**': { lines: 91, statements: 87, functions: 92, branches: 78 },
        'packages/selection/**': { lines: 94, statements: 91, functions: 97, branches: 86 },
        'packages/suite/**': { lines: 93, statements: 92, functions: 97, branches: 90 },
        'packages/ui/**': { lines: 88, statements: 86, functions: 90, branches: 83 },
      },
    },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'konva', 'react-konva'],
    alias: {
      '@renderer': path.resolve(__dirname, 'apps/cast/renderer'),
      // The studio's stylesheet subpath must match before the package-root alias below (alias keys match by prefix).
      '@lumacast/stream-studio/styles.css': path.resolve(__dirname, 'packages/stream-studio/src/styles.css'),
      // @generated-start lumacast-paths (tool/sync-tsconfig-paths.mjs; edit packages/, not this block)
      '@lumacast/automation': path.resolve(__dirname, 'packages/automation/src/index.ts'),
      '@lumacast/canvas': path.resolve(__dirname, 'packages/canvas/src/index.ts'),
      '@lumacast/commands': path.resolve(__dirname, 'packages/commands/src/index.ts'),
      '@lumacast/composition': path.resolve(__dirname, 'packages/composition/src/index.ts'),
      '@lumacast/desktop': path.resolve(__dirname, 'packages/desktop/src/index.ts'),
      '@lumacast/engine': path.resolve(__dirname, 'packages/engine/src/index.ts'),
      '@lumacast/kernel': path.resolve(__dirname, 'packages/kernel/src/index.ts'),
      '@lumacast/markers': path.resolve(__dirname, 'packages/markers/src/index.ts'),
      '@lumacast/persistence-sqlite': path.resolve(__dirname, 'packages/persistence-sqlite/src/index.ts'),
      '@lumacast/photo-imaging': path.resolve(__dirname, 'packages/photo-imaging/src/index.ts'),
      '@lumacast/photo-library': path.resolve(__dirname, 'packages/photo-library/src/index.ts'),
      '@lumacast/photo-model': path.resolve(__dirname, 'packages/photo-model/src/index.ts'),
      '@lumacast/playback': path.resolve(__dirname, 'packages/playback/src/index.ts'),
      '@lumacast/protocol': path.resolve(__dirname, 'packages/protocol/src/index.ts'),
      '@lumacast/selection': path.resolve(__dirname, 'packages/selection/src/index.ts'),
      '@lumacast/stream-host': path.resolve(__dirname, 'packages/stream-host/src/index.ts'),
      '@lumacast/stream-model': path.resolve(__dirname, 'packages/stream-model/src/index.ts'),
      '@lumacast/stream-studio': path.resolve(__dirname, 'packages/stream-studio/src/index.ts'),
      '@lumacast/suite': path.resolve(__dirname, 'packages/suite/src/index.ts'),
      '@lumacast/ui': path.resolve(__dirname, 'packages/ui/src/index.ts'),
      // @generated-end lumacast-paths
    },
  },
});
