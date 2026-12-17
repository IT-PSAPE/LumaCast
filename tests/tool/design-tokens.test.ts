// @vitest-environment node
//
// Guards the radius and spacing scales declared in packages/ui/src/theme.css.
//
// Why a test rather than a lint rule: `@theme { --radius-*: initial }` deletes
// Tailwind's stock radius namespace, so `rounded`, `rounded-sm`, `rounded-md`,
// `rounded-lg`, `rounded-xl` and `rounded-2xl` stop compiling — they emit NO
// border-radius at all rather than erroring. The failure is invisible in a
// build, in tsc and in a screenshot of a square-cornered box nobody looks at
// twice. This is what makes it visible.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The only radius names that survive `--radius-*: initial`. */
const RADIUS_NAMES = new Set(['hairline', 'control', 'container', 'surface', 'xl', 'full', 'none']);
/** Tailwind's per-corner and logical-property segments, which sit before the name. */
const SIDES = new Set(['t', 'b', 'l', 'r', 'tl', 'tr', 'bl', 'br', 's', 'e', 'ss', 'se', 'es', 'ee']);

/** border-radius values that are a shape, not a step on the scale. */
const SHAPE_RADII = /^(0|50%|9999px|var\(--radius-[a-z]+\))$/;

const SPACING_PROPERTY = /\b(padding|margin|gap|row-gap|column-gap)(-(top|right|bottom|left))?\s*:([^;}]*)/g;
/** An inline waiver. Section C of the adoption spec allows a literal only for a
 *  1px optical nudge or a fixed-size box, and only when it says so on the line. */
const WAIVER = /\/\*\s*off-grid:/;

function sourceFiles(extensions: readonly string[]): string[] {
  const found: string[] = [];
  const skip = new Set(['node_modules', 'out', 'dist', 'build', '.git', 'coverage', 'release']);
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (extensions.some((e) => entry.name.endsWith(e))) found.push(path.relative(ROOT, full));
    }
  };
  for (const top of ['apps', 'packages']) walk(path.join(ROOT, top));
  return found;
}

/** Comments and identifiers both contain the English word "rounded" (`const
 *  rounded =`, "Milliseconds are rounded…"), so only class strings are read. */
function classStrings(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  return [...withoutComments.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/gs)].map((m) => m[2]);
}

function deadRadiusClasses(source: string): string[] {
  const dead: string[] = [];
  for (const text of classStrings(source)) {
    for (const [token] of text.matchAll(/\brounded(?:-[a-z0-9[\]%.]+)*\b/g)) {
      const parts = token.split('-').slice(1);
      const name = (SIDES.has(parts[0]) ? parts.slice(1) : parts).join('-');
      if (!RADIUS_NAMES.has(name)) dead.push(token);
    }
  }
  return dead;
}

describe('radius scale', () => {
  it('no component uses a radius class that stopped compiling', () => {
    const offenders = sourceFiles(['.ts', '.tsx'])
      .map((file) => [file, deadRadiusClasses(fs.readFileSync(path.join(ROOT, file), 'utf8'))] as const)
      .filter(([, dead]) => dead.length > 0)
      .map(([file, dead]) => `${file}: ${[...new Set(dead)].join(', ')}`);
    expect(offenders, 'use rounded-{hairline,control,container,surface,full,none}').toEqual([]);
  });

  it('no stylesheet hardcodes a border-radius off the scale', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(['.css'])) {
      const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
      lines.forEach((line, index) => {
        for (const [, value] of line.matchAll(/(?:^|[;{\s])border-radius\s*:([^;}]*)/g)) {
          const trimmed = value.trim();
          if (!SHAPE_RADII.test(trimmed)) offenders.push(`${file}:${index + 1} ${trimmed}`);
        }
      });
    }
    expect(offenders, 'use var(--radius-*)').toEqual([]);
  });
});

describe('spacing scale', () => {
  it('no stylesheet hardcodes padding, margin or gap in pixels', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(['.css'])) {
      const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (WAIVER.test(line)) return;
        for (const match of line.matchAll(SPACING_PROPERTY)) {
          if (/\d+px/.test(match[4])) offenders.push(`${file}:${index + 1} ${match[0].trim()}`);
        }
      });
    }
    expect(offenders, 'use var(--space-*), or waive the line with /* off-grid: why */').toEqual([]);
  });

  it('the scale and the radius steps are declared exactly once, in the theme', () => {
    const theme = fs.readFileSync(path.join(ROOT, 'packages/ui/src/theme.css'), 'utf8');
    const declared = (name: string) => new RegExp(`^\\s*--${name}:`, 'm').test(theme);
    for (const step of ['space-0-5', 'space-1', 'space-1-5', 'space-2', 'space-2-5', 'space-3', 'space-3-5', 'space-4', 'space-5', 'space-6', 'space-8', 'space-12']) {
      expect(declared(step), `--${step} missing`).toBe(true);
    }
    for (const step of ['radius-hairline', 'radius-control', 'radius-container', 'radius-surface', 'radius-full']) {
      expect(declared(step), `--${step} missing`).toBe(true);
    }
    // The flip itself. Without it the stock scale is still live and every
    // class the first test rejects would silently keep working.
    expect(theme).toMatch(/--radius-\*:\s*initial;/);
  });
});

describe('package stylesheets', () => {
  // Tailwind only emits the theme variables it finds in a scanned file. An app that imports a package's stylesheet
  // without scanning its CSS builds cleanly and loses every `var(--space-*)` only that stylesheet uses.
  it('an app that imports a package stylesheet scans that package for CSS', () => {
    const offenders: string[] = [];
    const importing = sourceFiles(['.ts', '.tsx']).filter((file) => file.startsWith('apps/'));
    for (const file of importing) {
      for (const [, name] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/^import '@lumacast\/([a-z-]+)\/[\w-]+\.css';/gm)) {
        if (name === 'ui') continue; // theme.css is imported by the entry stylesheet itself.
        const app = file.split('/')[1];
        const scanned = sourceFiles(['.css'])
          .filter((css) => css.startsWith(`apps/${app}/`))
          .some((css) => new RegExp(`@source ['"][^'"]*packages/${name}/src/[^'"]*\\bcss\\b`).test(fs.readFileSync(path.join(ROOT, css), 'utf8')));
        if (!scanned) offenders.push(`${file}: apps/${app} needs an @source covering packages/${name}/src css`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('size, stroke and semantic tokens', () => {
  const theme = fs.readFileSync(path.join(ROOT, 'packages/ui/src/theme.css'), 'utf8');
  const declared = (name: string) => new RegExp(`^\\s*--${name}:`, 'm').test(theme);

  it('declares every Figma size, stroke, overlay and chrome token', () => {
    const names = [
      'stroke-hairline', 'stroke-regular', 'stroke-strong', 'radius-none', 'radius-xl',
      'spacing-chrome-title', 'spacing-chrome-status',
      ...['sm', 'md', 'lg'].map((step) => `spacing-icon-${step}`),
      ...['xs', 'sm', 'md', 'lg', 'xl', '2xl'].map((step) => `spacing-width-${step}`),
      'spacing-overlay-sm', 'spacing-overlay-md', 'spacing-overlay-lg',
      'spacing-switch-track-width', 'spacing-switch-track-height', 'spacing-switch-thumb',
      'spacing-toolbar-sm', 'spacing-toolbar-md', 'spacing-toolbar-lg',
      'spacing-row-sm', 'spacing-row-md', 'spacing-row-lg',
      'spacing-badge-md', 'spacing-badge-lg',
      'spacing-sidebar-min', 'spacing-sidebar-default', 'spacing-sidebar-max',
    ];
    for (const name of names) expect(declared(name), `--${name} missing`).toBe(true);
  });

  it('declares the semantic roles and gives each a light and a dark value', () => {
    for (const name of ['background-color-surface-raised', 'background-color-surface-inset', 'border-color-hover', 'text-color-disabled']) {
      expect(declared(name), `--${name} missing`).toBe(true);
      expect(theme.match(new RegExp(`^\\s*--${name}:`, 'gm'))?.length, `--${name} needs a default, a [data-theme="dark"] and a [data-theme="light"] value`).toBe(3);
    }
    expect(declared('color-provider-zoom')).toBe(true);
  });

  it('keeps the retired floating-icon size token out', () => {
    expect(theme).not.toContain('size-toolbar-floating-icon');
  });

  it('keeps the retired icon, badge and modal steps out', () => {
    for (const name of ['spacing-icon-xs', 'spacing-icon-xl', 'spacing-badge-sm', 'spacing-modal-full']) {
      expect(declared(name), `--${name} is retired`).toBe(false);
    }
  });

  it('shared components use no raw pixel, hex or rgba arbitrary values', () => {
    const dir = path.join(ROOT, 'packages/ui/src');
    const offenders: string[] = [];
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.tsx'))) {
      for (const text of classStrings(fs.readFileSync(path.join(dir, file), 'utf8'))) {
        for (const [match] of text.matchAll(/[\w:-]+-\[[^\]]*(?:\d(?:px|rem)|#[0-9a-fA-F]{3,}|rgba?\()[^\]]*\]/g)) {
          // Layout math over tokens (min(var(--x), 95vw)) is allowed; a bare literal is not.
          if (!/var\(--/.test(match)) offenders.push(`${file}: ${match}`);
        }
      }
    }
    expect(offenders, 'use a --spacing-*, --text-* or --stroke-* token').toEqual([]);
  });
});

describe('solid colour adoption', () => {
  it('uses contrast-safe solid roles instead of raw semantic fills with black or white foregrounds', () => {
    const rawFills = new Set(['bg-brand', 'bg-error', 'bg-success', 'bg-warning']);
    const offenders = sourceFiles(['.tsx'])
      .flatMap((file) => classStrings(fs.readFileSync(path.join(ROOT, file), 'utf8'))
        .filter((classes) => {
          const tokens = classes.split(/\s+/);
          return (tokens.includes('text-white') || tokens.includes('text-black')) && tokens.some((token) => rawFills.has(token));
        })
        .map((classes) => `${file}: ${classes}`));
    expect(offenders, 'use a primary button or bg-{brand,error,success,warning}-solid with text-on-solid').toEqual([]);
  });
});

describe('shared control states', () => {
  it('leaves generic focus and disabled styling to the shared theme', () => {
    const globalControlState = /(?:^|,)\s*(?:button|input|select|textarea):(?:focus-visible|disabled)\b/;
    const offenders: string[] = [];
    for (const file of sourceFiles(['.css']).filter((candidate) => candidate.startsWith('apps/') && candidate.includes('/renderer/'))) {
      const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').split('\n');
      lines.forEach((line, index) => {
        if (globalControlState.test(line)) offenders.push(`${file}:${index + 1} ${line.trim()}`);
      });
    }
    expect(offenders, 'scope app-specific states to their interaction instead of overriding generic controls').toEqual([]);
  });
});

describe('text styles', () => {
  /** Tailwind's stock sizes, the old Figma-less classes, and a pixel size in brackets. */
  const STOCK_SIZE = /^text-(xs|sm|base|md|lg|xl|\dxl)$/;
  const RETIRED_STYLE = /^(label-(xs|sm|md|lg|bg)|paragraph-(xs|sm|md|lg)|title-h[1-6])$/;
  const PIXEL_SIZE = /^text-\[\d/;

  function offTextStyles(source: string): string[] {
    const found: string[] = [];
    for (const text of classStrings(source)) {
      for (const token of text.split(/\s+/)) {
        const base = token.slice(token.lastIndexOf(':') + 1); // drop hover:, md:, data-[x]: …
        if (STOCK_SIZE.test(base) || RETIRED_STYLE.test(base) || PIXEL_SIZE.test(base)) found.push(token);
      }
    }
    return found;
  }

  it('no class string uses a text size outside the Figma styles', () => {
    // cn.ts lists the style names ('label-md') for tailwind-merge; they are not classes.
    const offenders = sourceFiles(['.ts', '.tsx'])
      .filter((file) => file !== 'packages/ui/src/cn.ts')
      .map((file) => [file, offTextStyles(fs.readFileSync(path.join(ROOT, file), 'utf8'))] as const)
      .filter(([, found]) => found.length > 0)
      .map(([file, found]) => `${file}: ${[...new Set(found)].join(', ')}`);
    expect(offenders, 'use text-{heading,body,label}-*, text-caption or text-annotation').toEqual([]);
  });

  it('the theme deletes the stock text scale', () => {
    const theme = fs.readFileSync(path.join(ROOT, 'packages/ui/src/theme.css'), 'utf8');
    expect(theme).toMatch(/--text-\*:\s*initial;/);
  });
});

describe('no pill shapes', () => {
  it('packages/ui/src has no shape prop and no pill literal', () => {
    const dir = path.join(ROOT, 'packages/ui/src');
    const offenders: string[] = [];
    for (const file of fs.readdirSync(dir).filter((name) => /\.tsx?$/.test(name))) {
      const source = fs.readFileSync(path.join(dir, file), 'utf8');
      const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
      if (classStrings(source).includes('pill')) offenders.push(`${file}: 'pill'`);
      if (/\bshape\s*[=?:]/.test(withoutComments)) offenders.push(`${file}: shape`);
    }
    expect(offenders, 'a control longer than it is tall takes a token radius, not rounded-full').toEqual([]);
  });
});
