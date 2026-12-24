import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const source = (name: string) => path.resolve(__dirname, `../../packages/${name}/src/index.ts`);

export default defineConfig(({ command }) => ({
  main: {
    // Workspace packages are TypeScript, so they are bundled. sharp and pdfium stay outside:
    // sharp is a native module and pdfium loads its WebAssembly from its own folder.
    plugins: [externalizeDepsPlugin({ exclude: ['@lumacast/desktop', '@lumacast/kernel', '@lumacast/media-model', '@lumacast/media-tools'] })],
    resolve: {
      alias: {
        '@lumacast/desktop': source('desktop'),
        '@lumacast/kernel': source('kernel'),
        '@lumacast/media-model': source('media-model'),
        '@lumacast/media-tools': source('media-tools'),
      },
    },
    build: { lib: { entry: path.resolve(__dirname, 'main/index.ts') } },
  },
  preload: {
    build: { lib: { entry: path.resolve(__dirname, 'main/preload.ts') } },
  },
  renderer: {
    root: path.resolve(__dirname, 'renderer'),
    plugins: [
      tailwindcss(),
      react(),
      ...(command === 'serve' ? [{
        name: 'recast-dev-csp',
        transformIndexHtml: (html: string) => html
          .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
          .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
          .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*"),
      }] : []),
    ],
    resolve: {
      dedupe: ['react', 'react-dom', '@base-ui/react'],
      alias: [
        { find: '@lumacast/ui/theme.css', replacement: path.resolve(__dirname, '../../packages/ui/src/theme.css') },
        { find: '@lumacast/ui', replacement: source('ui') },
        { find: '@lumacast/kernel', replacement: source('kernel') },
        { find: '@lumacast/media-model', replacement: source('media-model') },
      ],
    },
    build: {
      outDir: path.resolve(__dirname, 'out/renderer'),
      rollupOptions: { input: path.resolve(__dirname, 'renderer/index.html') },
    },
  },
}));
