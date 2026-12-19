#!/usr/bin/env node

// Guard: tracked files at the repository root must be configuration or
// documentation. Source, scripts and captured media belong under apps/,
// packages/, tool/ or tests/; a stray capture or scratch script at the root has
// been committed before (see the history of "Remove stray stream capture
// copies from the repo root"). Run by `npm run check:repo-root`, wired into the
// CI `architecture` step.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Root files that are configuration for the repo's own tooling.
const ALLOWED_FILES = new Set([
  'eslint.config.mjs',
  'playwright.config.ts',
  'playwright.webserver.cjs',
  'vitest.config.ts',
]);

// Extensions that make a root file "source or media" unless it is allowed above.
const GUARDED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.sh', '.ps1', '.swift', '.m', '.mm', '.c', '.cc', '.cpp', '.h', '.hpp',
  '.css', '.scss', '.html',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.icns',
  '.mov', '.mp4', '.mkv', '.webm', '.wav', '.mp3', '.flac', '.aiff',
  '.zip', '.tar', '.gz', '.dmg', '.exe', '.log',
]);

export function findRootViolations(trackedFiles) {
  return trackedFiles
    .filter((file) => !file.includes('/') && !file.includes('\\'))
    .filter((file) => !ALLOWED_FILES.has(file))
    .filter((file) => GUARDED_EXTENSIONS.has(path.extname(file).toLowerCase()));
}

export function trackedFiles(rootDir = ROOT) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: rootDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

export function main(rootDir = ROOT) {
  const violations = findRootViolations(trackedFiles(rootDir)).filter((file) => existsSync(path.join(rootDir, file)));
  if (violations.length === 0) {
    process.stdout.write('Repository root is clean: only configuration and documentation files are tracked there.\n');
    return 0;
  }
  process.stderr.write(
    `Source or media files are tracked at the repository root:\n${violations.map((file) => `  ${file}`).join('\n')}\n` +
      'Move them under apps/, packages/, tool/ or tests/, or add a genuine tool config to ALLOWED_FILES in tool/check-repo-root.mjs.\n',
  );
  return 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main();
}
