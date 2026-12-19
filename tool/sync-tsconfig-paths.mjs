#!/usr/bin/env node

// One source for the `@lumacast/*` path tables. Every workspace package under
// packages/ that has `src/index.ts` is addressed as `@lumacast/<dir>`; the same
// table used to be hand-copied into tsconfig.base.json, tsconfig.json and
// vitest.config.ts, where a package added to one and forgotten in another only
// failed at the first import. This script generates the three tables between
// `@generated-start/@generated-end lumacast-paths` markers, and `--check`
// (wired into CI) fails if any is stale. App tsconfigs that repeat the table
// (TS "paths" replaces the base wholesale) are verified, not rewritten: they
// belong to their apps.
//
//   node tool/sync-tsconfig-paths.mjs           regenerate
//   node tool/sync-tsconfig-paths.mjs --check   fail on drift (CI)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = '@generated-start lumacast-paths';
const END = '@generated-end lumacast-paths';

export function listPackages(rootDir = ROOT) {
  const packagesDir = path.join(rootDir, 'packages');
  return fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(packagesDir, entry.name, 'src', 'index.ts')))
    .map((entry) => entry.name)
    .sort();
}

export const FORMATS = {
  json: {
    file: 'tsconfig.base.json',
    entry: (name) => `"@lumacast/${name}": ["packages/${name}/src/index.ts"]`,
    join: ',\n',
    comment: (text) => `// ${text}`,
  },
  tsconfig: {
    file: 'tsconfig.json',
    entry: (name) => `"@lumacast/${name}": ["packages/${name}/src/index.ts"]`,
    join: ',\n',
    comment: (text) => `// ${text}`,
  },
  vitest: {
    file: 'vitest.config.ts',
    entry: (name) => `'@lumacast/${name}': path.resolve(__dirname, 'packages/${name}/src/index.ts')`,
    join: ',\n',
    trailing: ',',
    comment: (text) => `// ${text}`,
  },
};

/** Replaces the marked region of `text` with the generated entries; null when the markers are missing. */
export function renderTable(text, format, packages) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.includes(START));
  const end = lines.findIndex((line) => line.includes(END));
  if (start === -1 || end === -1 || end < start) return null;
  const indent = lines[start].match(/^\s*/)[0];
  const body = packages.map((name) => `${indent}${format.entry(name)}`).join(format.join) + (format.trailing ?? '');
  return [...lines.slice(0, start + 1), body, ...lines.slice(end)].join('\n');
}

/** App tsconfigs that repeat the table must list exactly the same packages. */
export function appTableDrift(rootDir, packages) {
  const drift = [];
  const appsDir = path.join(rootDir, 'apps');
  for (const app of fs.readdirSync(appsDir)) {
    const file = path.join(appsDir, app, 'tsconfig.json');
    if (!fs.existsSync(file)) continue;
    const listed = [...fs.readFileSync(file, 'utf8').matchAll(/"@lumacast\/([a-z0-9-]+)"/g)].map((match) => match[1]);
    if (listed.length === 0) continue; // resolves packages without a repeated table
    const missing = packages.filter((name) => !listed.includes(name));
    const extra = listed.filter((name) => !packages.includes(name));
    if (missing.length || extra.length) drift.push({ file: path.relative(rootDir, file), missing, extra });
  }
  return drift;
}

export function main(argv, rootDir = ROOT) {
  const check = argv.includes('--check');
  const packages = listPackages(rootDir);
  let failed = false;
  for (const format of Object.values(FORMATS)) {
    const file = path.join(rootDir, format.file);
    const current = fs.readFileSync(file, 'utf8');
    const next = renderTable(current, format, packages);
    if (next === null) {
      process.stderr.write(`${format.file}: missing "${START}" / "${END}" markers.\n`);
      failed = true;
    } else if (next !== current) {
      if (check) {
        process.stderr.write(`${format.file}: @lumacast path table is stale; run "npm run sync:paths".\n`);
        failed = true;
      } else {
        fs.writeFileSync(file, next);
        process.stdout.write(`updated ${format.file}\n`);
      }
    }
  }
  for (const entry of appTableDrift(rootDir, packages)) {
    process.stderr.write(`${entry.file}: path table differs from packages/ (missing: ${entry.missing.join(', ') || 'none'}; extra: ${entry.extra.join(', ') || 'none'}). Edit it by hand.\n`);
    failed = true;
  }
  if (!failed && check) process.stdout.write(`@lumacast path tables match packages/ (${packages.length} packages).\n`);
  return failed ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
