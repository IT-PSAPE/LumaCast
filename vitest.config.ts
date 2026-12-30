import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['tests/packages/photo-native/setup.ts'],
    // Concurrent SQLite and file operations can stall for 10–15s on hosted Windows runners.
    ...(process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true' ? { testTimeout: 30_000, hookTimeout: 30_000 } : {}),
    include: ['tests/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reportOnFailure: true,
      reportsDirectory: 'coverage',
      reporter: ['text-summary', 'json-summary', 'html'],
      include: ['apps/*/{main,renderer,preload,shared}/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts', '**/node_modules/**', '**/out/**', '**/dist/**', 'apps/*/resources/**'],
    },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'konva', 'react-konva'],
    alias: {
      '@renderer': path.resolve(__dirname, 'apps/cast/renderer'),
      // Package subpaths must match before the package-root aliases below (alias keys match by prefix).
      '@lumacast/stream-studio/styles.css': path.resolve(__dirname, 'packages/stream-studio/src/styles.css'),
      // @generated-start lumacast-paths (tool/sync-tsconfig-paths.mjs; edit packages/, not this block)
      '@lumacast/agent-chat': path.resolve(__dirname, 'packages/agent-chat/src/index.ts'),
      '@lumacast/agent-host': path.resolve(__dirname, 'packages/agent-host/src/index.ts'),
      '@lumacast/agent-model': path.resolve(__dirname, 'packages/agent-model/src/index.ts'),
      '@lumacast/automation': path.resolve(__dirname, 'packages/automation/src/index.ts'),
      '@lumacast/canvas': path.resolve(__dirname, 'packages/canvas/src/index.ts'),
      '@lumacast/commands': path.resolve(__dirname, 'packages/commands/src/index.ts'),
      '@lumacast/composition': path.resolve(__dirname, 'packages/composition/src/index.ts'),
      '@lumacast/desktop': path.resolve(__dirname, 'packages/desktop/src/index.ts'),
      '@lumacast/engine': path.resolve(__dirname, 'packages/engine/src/index.ts'),
      '@lumacast/installed-apps': path.resolve(__dirname, 'packages/installed-apps/src/index.ts'),
      '@lumacast/kernel': path.resolve(__dirname, 'packages/kernel/src/index.ts'),
      '@lumacast/media-model': path.resolve(__dirname, 'packages/media-model/src/index.ts'),
      '@lumacast/media-tools': path.resolve(__dirname, 'packages/media-tools/src/index.ts'),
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
