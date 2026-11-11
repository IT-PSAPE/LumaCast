#!/usr/bin/env node

// Warns when the tracked prebuilt NDI addon (a development fallback for
// machines without a toolchain) is older than the native sources it was built
// from. It never fails: the prebuilt binary is a convenience, and CI builds the
// addon from source. Needs full git history (fetch-depth 0) to compare commits.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PREBUILT = 'packages/ndi-native/bin/darwin-arm64-133/ndi-native.node';
const SOURCES = [
  'packages/ndi-native/src/ndi_native.cc',
  'packages/ndi-native/src/gpu-texture.h',
  'packages/ndi-native/src/gpu-texture-mac.mm',
  'packages/ndi-native/binding.gyp',
];

function lastCommitSeconds(file, rootDir) {
  const result = spawnSync('git', ['log', '-1', '--format=%ct', '--', file], { cwd: rootDir, encoding: 'utf8' });
  if (result.status !== 0) return null;
  const value = Number(result.stdout.trim());
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function staleSources(times) {
  const prebuilt = times[PREBUILT];
  if (prebuilt == null) return [];
  return SOURCES.filter((source) => times[source] != null && times[source] > prebuilt);
}

export function main({ rootDir = ROOT } = {}) {
  const times = Object.fromEntries([PREBUILT, ...SOURCES].map((file) => [file, lastCommitSeconds(file, rootDir)]));
  const stale = staleSources(times);
  if (stale.length === 0) {
    process.stdout.write('Prebuilt NDI addon is not older than its native sources (or history is unavailable).\n');
    return 0;
  }
  const message = `${PREBUILT} predates later changes to ${stale.join(', ')}. Rebuild it (npm run build:ndi-native) and refresh the tracked fallback, or leave it knowing the dev fallback may be stale.`;
  process.stdout.write(process.env.GITHUB_ACTIONS === 'true' ? `::warning::${message}\n` : `Warning: ${message}\n`);
  return 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = main();
}
