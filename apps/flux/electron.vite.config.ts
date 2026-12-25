import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { build as viteBuild, type Plugin } from 'vite';

// The config runs with apps/flux as the working directory via the root
// workspace scripts. Builds and installers stay inside the app.

// Workspace packages whose package.json "main" points straight at
// src/index.ts (raw ESM TypeScript, no build step of their own). Externalizing
// them would emit require("@lumacast/<name>") in the bundled output, and
// Node's CJS loader cannot parse that raw source — so they stay bundled via the
// alias below instead.
const BUNDLED_WORKSPACE_PACKAGES = [
  '@lumacast/ui',
  '@lumacast/kernel',
  '@lumacast/agent-model',
  '@lumacast/agent-host',
  '@lumacast/agent-chat',
  '@lumacast/selection',
  '@lumacast/desktop',
  '@lumacast/photo-model',
  '@lumacast/photo-imaging',
  '@lumacast/photo-library',
] as const;

function workspaceAlias(): Record<string, string> {
  return Object.fromEntries(
    BUNDLED_WORKSPACE_PACKAGES.map((name) => [
      name,
      path.resolve(__dirname, '../../packages', name.replace('@lumacast/', ''), 'src/index.ts'),
    ]),
  );
}

// out/mcp/stdio.mjs is the bridge an MCP client starts with `node`. A packaged
// build copies only this one file into resources/, where nothing could resolve
// a package, so everything it uses is inlined.
function mcpBridgePlugin(): Plugin {
  let building = false;
  return {
    name: 'lumaflux-mcp-bridge',
    enforce: 'post',
    async closeBundle() {
      if (building) return;
      building = true;
      try {
        await viteBuild({
          configFile: false,
          logLevel: 'warn',
          ssr: { noExternal: true },
          build: {
            outDir: path.resolve(__dirname, 'out/mcp'),
            emptyOutDir: false,
            ssr: true,
            target: 'node22',
            minify: false,
            lib: {
              entry: path.resolve(__dirname, 'main/mcp/stdio.ts'),
              fileName: () => 'stdio.mjs',
              formats: ['es'],
            },
            rollupOptions: {
              external: [/^node:/],
              output: {
                banner:
                  "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
              },
            },
          },
        });
      } finally {
        building = false;
      }
    },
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

export default defineConfig({
  main: {
    plugins: [
      // sharp and @lumacast/photo-native are native, so they stay outside too.
      externalizeDepsPlugin({ exclude: [...BUNDLED_WORKSPACE_PACKAGES], include: ['sharp', '@lumacast/photo-native'] }),
      mcpBridgePlugin(),
    ],
    build: {
      outDir: 'out/main',
      lib: {
        entry: {
          index: path.resolve(__dirname, 'main/index.ts'),
          // Started as a process of its own.
          'engine/host': path.resolve(__dirname, 'main/engine/host.ts'),
        },
      },
    },
    resolve: {
      alias: workspaceAlias(),
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: [...BUNDLED_WORKSPACE_PACKAGES] })],
    build: {
      outDir: 'out/preload',
      lib: {
        entry: path.resolve(__dirname, 'main/preload.ts'),
      },
    },
    resolve: {
      alias: workspaceAlias(),
    },
  },
  renderer: {
    root: path.resolve(__dirname, 'renderer'),
    build: {
      outDir: path.resolve(__dirname, 'out/renderer'),
      rollupOptions: {
        input: path.resolve(__dirname, 'renderer/index.html'),
        output: {
          manualChunks: rendererManualChunks,
        },
      },
    },
    resolve: {
      // The renderer holds the photo *domain model* and the shared UI
      // primitives, never the Node-side imaging or library packages: image work
      // reaches it over the typed DesktopAPI IPC contract.
      dedupe: ['react', 'react-dom', '@base-ui/react'],
      alias: [
        // Exact match first: the shared stylesheet is consumed through its
        // public `@lumacast/ui/theme.css` subpath (mapped in the package's
        // "exports"). The generic alias below would otherwise rewrite it to
        // `src/index.ts/theme.css`, which does not exist.
        {
          find: '@lumacast/ui/theme.css',
          replacement: path.resolve(__dirname, '../../packages/ui/src/theme.css'),
        },
        ...Object.entries(workspaceAlias()).map(([find, replacement]) => ({ find, replacement })),
      ],
    },
    plugins: [tailwindcss(), react()],
  },
});
