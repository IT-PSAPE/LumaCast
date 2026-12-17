import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const html = fs.readFileSync(path.resolve(__dirname, '../../../../apps/stream/renderer/index.html'), 'utf8');
const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
const directive = (name: string) => csp.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `));

describe('standalone Stream renderer CSP', () => {
  it('permits WebAssembly compilation without permitting JavaScript evaluation', () => {
    expect(directive('script-src')).toBe("script-src 'self' 'wasm-unsafe-eval'");
  });

  it('keeps data URLs out of connections', () => {
    expect(directive('connect-src')).toBe("connect-src 'self' ws://localhost:*");
  });
});
