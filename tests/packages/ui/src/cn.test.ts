import { describe, expect, it } from 'vitest';
import { cn } from '@lumacast/ui';

// tailwind-merge only drops an earlier class when it recognises both as the
// same property. The semantic radius scale is ours, not Tailwind's, so without
// the `extend` in cn.ts `rounded-control` and `rounded-full` both survive the
// merge and the winner is decided by stylesheet order instead of by the call
// site — a component's `className` override silently stops working. This is
// invisible until someone looks closely at one corner, so it is pinned here.
describe('cn', () => {
  it('lets a later radius override an earlier one, in either direction', () => {
    expect(cn('rounded-control', 'rounded-full')).toBe('rounded-full');
    expect(cn('rounded-full', 'rounded-control')).toBe('rounded-control');
    expect(cn('rounded-container', 'rounded-none')).toBe('rounded-none');
  });

  it('treats a per-corner radius as separate from the all-corner one', () => {
    expect(cn('rounded-surface', 'rounded-br-hairline')).toBe('rounded-surface rounded-br-hairline');
    expect(cn('rounded-br-control', 'rounded-br-hairline')).toBe('rounded-br-hairline');
  });

  it('lets a later Figma text style replace an earlier one, and keeps the colour', () => {
    expect(cn('text-label-sm', 'text-body-sm')).toBe('text-body-sm');
    expect(cn('text-label-sm text-primary', 'text-caption')).toBe('text-primary text-caption');
  });

  it('still merges the Tailwind scales it already knew', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('text-primary', 'text-secondary')).toBe('text-secondary');
  });
});

describe('cn size tokens', () => {
  it('knows every --spacing-* token in the theme, so a later size overrides an earlier one', async () => {
    const { readFileSync } = await import('node:fs');
    const theme = readFileSync('packages/ui/src/theme.css', 'utf8');
    const names = [...theme.matchAll(/^\s*--spacing-([a-z0-9-]+):/gm)].map((m) => m[1] as string);
    expect(names.length).toBeGreaterThan(40);
    for (const name of names) expect(cn(`h-${name}`, 'h-auto'), `--spacing-${name}`).toBe('h-auto');
  });
});
