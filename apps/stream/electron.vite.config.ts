import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadEnv } from 'vite';
import { build as viteBuild, type Plugin } from 'vite';

// Workspace packages whose package.json "main" is raw TypeScript. They must be
// bundled (aliased) rather than externalized, or the main bundle would
// require() unparseable source at runtime.
const BUNDLED_MAIN_PACKAGES = {
  '@lumacast/desktop': path.resolve(__dirname, '../../packages/desktop/src/index.ts'),
  '@lumacast/kernel': path.resolve(__dirname, '../../packages/kernel/src/index.ts'),
  '@lumacast/stream-model': path.resolve(__dirname, '../../packages/stream-model/src/index.ts'),
  '@lumacast/stream-host': path.resolve(__dirname, '../../packages/stream-host/src/index.ts'),
};

// The sandboxed preload may only require Electron's own modules, so stream-model (no Node, no Electron) is
// bundled into it rather than left as a runtime require.
const BUNDLED_PRELOAD_PACKAGES = {
  '@lumacast/stream-model': BUNDLED_MAIN_PACKAGES['@lumacast/stream-model'],
};

// Embed the noise suppressor's WASM for direct decoding without a CSP-governed fetch.
function inlineWasmDataUris() {
  return {
    name: 'stream-inline-wasm-data-uris',
    enforce: 'pre' as const,
    load(id: string) {
      const [filePath, query] = id.split('?', 2);
      if (!filePath.endsWith('.wasm') || !query?.split('&').includes('inline')) return null;
      const dataUri = `data:application/wasm;base64,${readFileSync(filePath).toString('base64')}`;
      return `export default ${JSON.stringify(dataUri)};`;
    },
  };
}

function buildNdiHostBundlePlugin(): Plugin {
  let inProgress = false;
  return {
    name: 'lumastream-ndi-host-bundle',
    enforce: 'post',
    async closeBundle() {
      if (inProgress) return;
      inProgress = true;
      try {
        await viteBuild({
          configFile: false,
          logLevel: 'warn',
          build: {
            outDir: path.resolve(__dirname, 'out/main'),
            emptyOutDir: false,
            ssr: true,
            target: 'node22',
            sourcemap: true,
            lib: {
              entry: path.resolve(__dirname, '../../packages/stream-host/src/ndi-host.ts'),
              fileName: () => 'ndi-host.js',
              formats: ['cjs'],
            },
            rollupOptions: { external: ['electron', /^node:/, '@lumacast/ndi-native'] },
          },
        });
      } finally {
        inProgress = false;
      }
    },
  };
}

function buildPresentationWorkerPlugin(): Plugin {
  let inProgress = false;
  return {
    name: 'lumastream-presentation-worker-bundle',
    enforce: 'post',
    async closeBundle() {
      if (inProgress) return;
      inProgress = true;
      try {
        await viteBuild({
          configFile: false,
          logLevel: 'warn',
          plugins: [externalizeDepsPlugin()],
          build: {
            outDir: path.resolve(__dirname, 'out/main'),
            emptyOutDir: false,
            ssr: true,
            target: 'node22',
            sourcemap: true,
            lib: {
              entry: path.resolve(__dirname, '../../packages/stream-host/src/presentation-worker.ts'),
              fileName: () => 'presentation-worker.js',
              formats: ['cjs'],
            },
            rollupOptions: { external: [/^node:/] },
          },
        });
      } finally { inProgress = false; }
    },
  };
}

export default defineConfig(({ mode }) => {
  const appEnvironment = loadEnv(mode, path.resolve(__dirname, '../..'), '');
  return {
  main: {
    plugins: [
      externalizeDepsPlugin({ exclude: Object.keys(BUNDLED_MAIN_PACKAGES) }),
      buildNdiHostBundlePlugin(),
      buildPresentationWorkerPlugin(),
    ],
    resolve: { alias: BUNDLED_MAIN_PACKAGES },
    define: {
      'process.env.LUMASTREAM_GOOGLE_CLIENT_ID': JSON.stringify(appEnvironment.LUMASTREAM_GOOGLE_CLIENT_ID ?? process.env.LUMASTREAM_GOOGLE_CLIENT_ID ?? ''),
      'process.env.LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID': JSON.stringify(appEnvironment.LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID ?? process.env.LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID ?? ''),
    },
    build: { outDir: 'out/main', lib: { entry: path.resolve(__dirname, 'main/index.ts') } },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: Object.keys(BUNDLED_PRELOAD_PACKAGES) })],
    resolve: { alias: BUNDLED_PRELOAD_PACKAGES },
    build: { outDir: 'out/preload', lib: { entry: path.resolve(__dirname, 'main/preload.ts') } },
  },
  renderer: {
    root: path.resolve(__dirname, 'renderer'),
    plugins: [inlineWasmDataUris(), tailwindcss(), react()],
    resolve: {
      dedupe: ['react', 'react-dom', '@base-ui/react'],
      alias: [
        { find: '@lumacast/selection', replacement: path.resolve(__dirname, '../../packages/selection/src/index.ts') },
        { find: '@lumacast/stream-model', replacement: path.resolve(__dirname, '../../packages/stream-model/src/index.ts') },
        { find: '@lumacast/stream-studio/styles.css', replacement: path.resolve(__dirname, '../../packages/stream-studio/src/styles.css') },
        { find: '@lumacast/stream-studio', replacement: path.resolve(__dirname, '../../packages/stream-studio/src/index.ts') },
        { find: '@lumacast/ui/theme.css', replacement: path.resolve(__dirname, '../../packages/ui/src/theme.css') },
        { find: '@lumacast/ui', replacement: path.resolve(__dirname, '../../packages/ui/src/index.ts') },
      ],
    },
    build: { assetsInlineLimit: 0, outDir: path.resolve(__dirname, 'out/renderer'), rollupOptions: { input: path.resolve(__dirname, 'renderer/index.html') } },
  },
  };
});
