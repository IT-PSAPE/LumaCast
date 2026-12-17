// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The root tsconfig leaves Chord, Cloud and Flux renderers to their own app
// projects, so `npm run typecheck` (root tsc plus every workspace's `typecheck`
// script) is what covers the repository. This guard keeps that true: every
// app declares the script, and its tsconfig includes every source directory it
// has, so a new directory cannot silently go unchecked.
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const APPS_DIR = path.join(ROOT, 'apps');
const SOURCE_DIRS = ['main', 'preload', 'renderer', 'shared'];

function hasFiles(dir: string, extensions: string[]): boolean {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'out' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() ? hasFiles(full, extensions) : extensions.some((extension) => entry.name.endsWith(extension))) return true;
  }
  return false;
}

const apps = fs.readdirSync(APPS_DIR).filter((name) => fs.existsSync(path.join(APPS_DIR, name, 'package.json')));

describe('typecheck coverage', () => {
  it('finds every app', () => {
    expect(apps.sort()).toEqual(['cast', 'chord', 'cloud', 'flux', 'recast', 'soundboard', 'stream']);
  });

  it.each(apps)('%s declares a typecheck script and its tsconfig includes every source directory', (app) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(APPS_DIR, app, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    expect(manifest.scripts?.typecheck, `${app}: package.json needs a typecheck script (root \`npm run typecheck\` runs it)`).toMatch(/tsc/);

    const config = ts.readConfigFile(path.join(APPS_DIR, app, 'tsconfig.json'), ts.sys.readFile);
    expect(config.error).toBeUndefined();
    const include = (config.config as { include?: string[] }).include ?? [];
    for (const dir of SOURCE_DIRS) {
      const appDir = path.join(APPS_DIR, app, dir);
      if (hasFiles(appDir, ['.ts'])) expect(include, `${app}: ${dir}/**/*.ts`).toContain(`${dir}/**/*.ts`);
      if (hasFiles(appDir, ['.tsx'])) expect(include, `${app}: ${dir}/**/*.tsx`).toContain(`${dir}/**/*.tsx`);
    }
  });
});
