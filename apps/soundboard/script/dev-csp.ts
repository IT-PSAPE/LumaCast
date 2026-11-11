import type { Plugin } from 'vite';

/** Adds the Vite HMR websocket to connect-src. Applied to the dev server only, never to builds. */
export function allowDevWebSocket(html: string): string {
  return html.replace("connect-src 'self'", "connect-src 'self' ws://localhost:*");
}

export function devCspPlugin(): Plugin {
  return { name: 'soundboard-dev-csp', apply: 'serve', transformIndexHtml: allowDevWebSocket };
}
