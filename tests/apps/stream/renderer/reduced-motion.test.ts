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
