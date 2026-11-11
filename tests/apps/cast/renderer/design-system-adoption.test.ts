import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Cast's renderer composes @lumacast/ui; it must not import the headless
// library directly or re-grow local forks of ui primitives.
const ROOT = join(__dirname, '../../../../apps/cast/renderer');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(path) ? [path] : [];
  });
}

describe('cast renderer design-system adoption', () => {
  it('has no direct @base-ui imports', () => {
    const offenders = sourceFiles(ROOT).filter((file) => /from\s+['"]@base-ui\//.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it.each([
    'components/form/dropdown.tsx',
    'components/display/accordion.tsx',
    'components/form/inspector-slider.tsx',
    'components/form/color-picker/hue-slider.tsx',
    'components/form/color-picker/alpha-slider.tsx',
    'components/layout/use-scroll-active-item',
    'components/overlays/dialog.tsx',
  ])('does not keep the local fork %s', (relative) => {
    expect(existsSync(join(ROOT, relative))).toBe(false);
  });

  it('uses Button rather than the deprecated ReacstButton alias', () => {
    const offenders = sourceFiles(ROOT).filter((file) => /\bReacstButton\b(?!Group)/.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
