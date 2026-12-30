import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build as viteBuild, loadEnv, type Plugin } from 'vite';
import { windowsFiguresPlugin } from './script/windows-figures';
import { youtubeTokenEndpoint } from '../../tool/youtube-sign-in/endpoint.mjs';
import { devCspPlugin } from './script/dev-csp';

// Every path in this config is app-local: sources live in apps/cast/main and
// apps/cast/renderer, builds land in apps/cast/out, and this config runs with
// apps/cast as the working directory (via the root `build:cast`/`dev:cast`
// workspace scripts), so relative outDirs stay inside the app. Workspace
// packages resolve to ../../packages/<name>/src/index.ts — the same public
// entry points tsconfig.base.json maps — because those packages ship raw
// TypeScript with no build step of their own.

// Workspace packages whose package.json "main" points straight at
// src/index.ts (raw ESM TypeScript). Externalizing them would emit
// require("@lumacast/<name>") in the bundled output, and Node's CJS loader
// cannot parse that raw source — so they stay bundled via the alias below
// instead. @lumacast/ndi-native is deliberately absent: it is a native addon
// and must stay external (see rollupOptions.external below).
const BUNDLED_WORKSPACE_PACKAGES = [
  '@lumacast/kernel',
  '@lumacast/agent-model',
  '@lumacast/agent-host',
  '@lumacast/agent-chat',
  '@lumacast/composition',
  '@lumacast/automation',
  '@lumacast/commands',
  '@lumacast/protocol',
  '@lumacast/persistence-sqlite',
  '@lumacast/engine',
  '@lumacast/playback',
  '@lumacast/canvas',
  '@lumacast/selection',
  '@lumacast/ui',
  '@lumacast/desktop',
  '@lumacast/suite',
  '@lumacast/installed-apps',
  // The stream runtime. stream-model is also bundled into the sandboxed preload, which may require only `electron`.
  '@lumacast/stream-model',
  '@lumacast/stream-host',
  '@lumacast/stream-studio',
] as const;

function workspaceAlias(): Record<string, string> {
  return Object.fromEntries(
    BUNDLED_WORKSPACE_PACKAGES.map((name) => [
      name,
      path.resolve(__dirname, '../../packages', name.replace('@lumacast/', ''), 'src/index.ts'),
    ]),
  );
}

// Embed `*.wasm?inline` for direct decoding by the noise suppressor without a CSP-governed fetch.
function inlineWasmDataUris(): Plugin {
  return {
    name: 'cast-inline-wasm-data-uris',
    enforce: 'pre',
    load(id) {
      const [filePath, query] = id.split('?', 2);
      if (!filePath.endsWith('.wasm') || !query?.split('&').includes('inline')) return null;
      const dataUri = `data:application/wasm;base64,${readFileSync(filePath).toString('base64')}`;
      return `export default ${JSON.stringify(dataUri)};`;
    },
  };
}

// Builds utility-process entry points as separate CJS bundles alongside the
// main process bundle. electron-vite's default lib mode only supports one
// entry, while each utilityProcess.fork target needs its own module file.
function buildUtilityHostBundlesPlugin(): Plugin {
  let inProgress = false;
  return {
    name: 'lumacast-utility-host-bundles',
    enforce: 'post',
    async closeBundle() {
      if (inProgress) return;
      inProgress = true;
      try {
        for (const host of [
          { source: 'main/ndi/ndi-host.ts', output: 'ndi-host.js' },
          { source: 'main/persistence/persistence-host.ts', output: 'persistence-host.js' },
          { source: 'main/mcp/mcp-host.ts', output: 'mcp-host.js' },
          // The stream runtime's programs carry a `stream-` prefix: `ndi-host.js` above is Cast's own NDI host.
          { source: '../../packages/stream-host/src/ndi-host.ts', output: 'stream-ndi-host.js' },
          { source: '../../packages/stream-host/src/presentation-worker.ts', output: 'stream-presentation-worker.js' },
        ]) {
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
                // SSR library builds name the file after the entry, so the entry is keyed by its output name: the stream
                // runtime's ndi-host.ts would otherwise overwrite Cast's own ndi-host.js.
                entry: { [host.output.replace(/\.js$/, '')]: path.resolve(__dirname, host.source) },
                fileName: () => host.output,
                formats: ['cjs']
              },
              rollupOptions: {
                external: ['electron', /^node:/, '@lumacast/ndi-native']
              }
            },
            resolve: {
              alias: workspaceAlias()
            }
          });
        }
      } finally {
        inProgress = false;
      }
    }
  };
}

function rendererManualChunks(id: string): string | undefined {
  const normalizedId = id.split(path.sep).join('/');

  if (
    normalizedId.includes('/node_modules/react/') ||
    normalizedId.includes('/node_modules/react-dom/') ||
    normalizedId.includes('/node_modules/scheduler/')
  ) {
    return 'vendor-react';
  }

  if (normalizedId.includes('/node_modules/@phosphor-icons/react/')) {
    return 'vendor-ui';
  }

  return undefined;
}

export default defineConfig(({ mode }) => {
  // Public client IDs are baked into the main bundle at build time.
  const appEnvironment = loadEnv(mode, path.resolve(__dirname, '../..'), '');
  const publicIdDefine = (name: string) => JSON.stringify(appEnvironment[name] ?? process.env[name] ?? '');
  return {
  main: {
    plugins: [
      externalizeDepsPlugin({ exclude: [...BUNDLED_WORKSPACE_PACKAGES] }),
      windowsFiguresPlugin(__dirname),
      buildUtilityHostBundlesPlugin()
    ],
    define: {
      __CAST_YOUTUBE_TOKEN_ENDPOINT__: JSON.stringify(youtubeTokenEndpoint(appEnvironment.LUMACAST_YOUTUBE_TOKEN_ORIGIN)),
      'process.env.LUMACAST_GOOGLE_CLIENT_ID': publicIdDefine('LUMACAST_GOOGLE_CLIENT_ID'),
      'process.env.LUMACAST_ZOOM_PUBLIC_CLIENT_ID': publicIdDefine('LUMACAST_ZOOM_PUBLIC_CLIENT_ID'),
    },
    build: {
      outDir: 'out/main',
      lib: {
        entry: path.resolve(__dirname, 'main/index.ts')
      }
    },
    resolve: {
      alias: workspaceAlias()
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: [...BUNDLED_WORKSPACE_PACKAGES] })],
    build: {
      outDir: 'out/preload',
      lib: {
        entry: { preload: path.resolve(__dirname, 'main/preload.ts'), 'ndi-gpu-preload': path.resolve(__dirname, 'main/ndi-gpu-preload.ts') }
      }
    },
    resolve: {
      alias: workspaceAlias()
    }
  },
  renderer: {
    root: path.resolve(__dirname, 'renderer'),
    build: {
      outDir: path.resolve(__dirname, 'out/renderer'),
      // Audio worklets load through `?url` and must stay files: a data: URL is not an allowed script source.
      assetsInlineLimit: (filePath) => (filePath.endsWith('.js') ? false : undefined),
      rollupOptions: {
        input: path.resolve(__dirname, 'renderer/index.html'),
        output: {
          manualChunks: rendererManualChunks,
        },
      }
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'konva', 'react-konva', '@base-ui/react'],
      alias: [
        // Exact match first: the shared stylesheet is consumed through its
        // public `@lumacast/ui/theme.css` subpath (mapped in the package's
        // "exports"). It must resolve to the CSS file itself — the generic
        // package alias below would otherwise rewrite it to
        // `src/index.ts/theme.css`, which does not exist.
        {
          find: '@lumacast/ui/theme.css',
          replacement: path.resolve(__dirname, '../../packages/ui/src/theme.css'),
        },
        { find: '@lumacast/stream-studio/styles.css', replacement: path.resolve(__dirname, '../../packages/stream-studio/src/styles.css') },
        { find: '@renderer', replacement: path.resolve(__dirname, 'renderer') },
        ...Object.entries(workspaceAlias()).map(([find, replacement]) => ({ find, replacement })),
      ],
    },
    plugins: [inlineWasmDataUris(), tailwindcss(), react(), devCspPlugin()]
  }
  };
});
