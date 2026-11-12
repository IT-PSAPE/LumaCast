import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('reduced motion', () => {
  it('turns off every chrome animation and transition under prefers-reduced-motion', () => {
    const css = readFileSync('apps/stream/renderer/style.css', 'utf8');
    const block = /@media \(prefers-reduced-motion: reduce\) \{([^}]*\{[^}]*\}[^}]*)\}/.exec(css)?.[1] ?? '';
    expect(block).toMatch(/animation:\s*none\s*!important/);
    expect(block).toMatch(/transition:\s*none\s*!important/);
  });
});

describe('dark-only interface (ADR-0139)', () => {
  it('pins the dark theme and never reads prefers-color-scheme', () => {
    const html = readFileSync('apps/stream/renderer/index.html', 'utf8');
    const css = readFileSync('apps/stream/renderer/style.css', 'utf8');
    expect(html).toMatch(/<html[^>]*data-theme="dark"/);
    expect(css).toMatch(/color-scheme:\s*dark/);
    expect(css).not.toMatch(/prefers-color-scheme/);
  });
});
