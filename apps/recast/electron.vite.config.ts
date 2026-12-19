import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

export default defineConfig(({ command }) => ({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@lumacast/desktop', '@lumacast/kernel'] })],
    resolve: {
      alias: {
        '@lumacast/desktop': path.resolve(__dirname, '../../packages/desktop/src/index.ts'),
        '@lumacast/kernel': path.resolve(__dirname, '../../packages/kernel/src/index.ts'),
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
        { find: '@lumacast/ui', replacement: path.resolve(__dirname, '../../packages/ui/src/index.ts') },
        { find: '@lumacast/kernel', replacement: path.resolve(__dirname, '../../packages/kernel/src/index.ts') },
      ],
    },
    build: {
      outDir: path.resolve(__dirname, 'out/renderer'),
      rollupOptions: { input: path.resolve(__dirname, 'renderer/index.html') },
    },
  },
}));
