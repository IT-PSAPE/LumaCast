import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowDevServerCsp } from '../../../../apps/cast/script/dev-csp';

const html = fs.readFileSync(path.resolve(__dirname, '../../../../apps/cast/renderer/index.html'), 'utf8');
const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
const directive = (policy: string, name: string) => policy.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? '';

describe('packaged renderer CSP', () => {
  it('forbids inline <style> elements; only style attributes may be inline', () => {
    expect(directive(csp, 'style-src')).toBe("style-src 'self'");
    expect(directive(csp, 'style-src-attr')).toBe("style-src-attr 'unsafe-inline'");
    expect(directive(csp, 'style-src-elem')).toBe('');
  });

  it('has no loopback origin in connect-src', () => {
    const connect = directive(csp, 'connect-src');
    expect(connect).toBe("connect-src 'self' cast-media: lumastream:");
    expect(csp).not.toMatch(/localhost|127\.0\.0\.1/);
  });

  it("lets Stream's managed media and YouTube thumbnails load, and nothing else remote", () => {
    expect(directive(csp, 'img-src')).toBe("img-src 'self' data: blob: cast-media: lumastream: https://i.ytimg.com");
    expect(directive(csp, 'media-src')).toBe("media-src 'self' data: blob: cast-media: lumastream:");
    expect(csp.match(/https?:\/\/[^\s;"]+/g)).toEqual(['https://i.ytimg.com']);
  });

  it('keeps scripts and objects locked down', () => {
    expect(directive(csp, 'script-src')).toBe("script-src 'self' blob: 'wasm-unsafe-eval'");
    expect(directive(csp, 'object-src')).toBe("object-src 'none'");
  });
});

describe('dev-server CSP relaxation', () => {
  it('adds HMR loopback and inline style elements for the dev server only', () => {
    const dev = allowDevServerCsp(html);
    expect(dev).toContain('ws://localhost:*');
    expect(dev).toContain("style-src-elem 'self' 'unsafe-inline'");
    expect(html).not.toContain('ws://localhost');
  });
});
