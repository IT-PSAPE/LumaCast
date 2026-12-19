import type { Plugin } from 'vite';

/**
 * The packaged renderer CSP is strict: `connect-src` has no loopback origin and
 * inline `<style>` elements are not allowed (built CSS is a linked file under
 * 'self'). The Vite dev server needs both: the HMR websocket, and `<style>`
 * elements it injects through JavaScript. This relaxes the policy for the dev
 * server only (`apply: 'serve'`), never for builds.
 */
const DEV_CONNECT = 'ws://localhost:* http://localhost:* ws://127.0.0.1:* http://127.0.0.1:*';

export function allowDevServerCsp(html: string): string {
  return html
    .replace("connect-src 'self'", `connect-src 'self' ${DEV_CONNECT}`)
    .replace("style-src 'self'", "style-src 'self'; style-src-elem 'self' 'unsafe-inline'");
}

export function devCspPlugin(): Plugin {
  return { name: 'cast-dev-csp', apply: 'serve', transformIndexHtml: allowDevServerCsp };
}
