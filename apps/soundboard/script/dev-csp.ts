import type { Plugin } from 'vite';

/**
 * Relaxes the CSP for the dev server only, never for builds: the Vite HMR websocket, and inline style
 * elements because the dev server injects CSS through JavaScript. Built CSS is a linked file under 'self'.
 */
export function allowDevWebSocket(html: string): string {
  return html
    .replace("connect-src 'self'", "connect-src 'self' ws://localhost:*")
    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");
}

export function devCspPlugin(): Plugin {
  return { name: 'soundboard-dev-csp', apply: 'serve', transformIndexHtml: allowDevWebSocket };
}
