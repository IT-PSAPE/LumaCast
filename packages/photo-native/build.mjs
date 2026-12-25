// Compiles the addon when it is missing or older than its sources. Run before
// dev, builds and tests; it costs a few milliseconds when there is nothing to do.
//
//   node build.mjs [--force] [--arch arm64|x64]
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const compiled = path.join(here, 'build', 'Release', 'photo_native.node');
const output = path.join(here, 'bin', 'photo_native.node');

function newest(target) {
  const info = statSync(target);
  if (!info.isDirectory()) return info.mtimeMs;
  return Math.max(0, ...readdirSync(target).map((name) => newest(path.join(target, name))));
}

export function isBuilt() {
  try {
    const built = statSync(output).mtimeMs;
    return ['src', 'vendor', 'binding.gyp'].every((name) => newest(path.join(here, name)) <= built);
  } catch {
    return false;
  }
}

/** Puts the new addon in place in one step: there is always a whole one, and a running app keeps the one it has open. */
function install() {
  const next = `${output}.${process.pid}`;
  mkdirSync(path.dirname(output), { recursive: true });
  copyFileSync(compiled, next);
  try {
    renameSync(next, output);
  } catch (cause) {
    rmSync(next, { force: true });
    throw new Error('LumaFlux is running and holds the photo engine. Quit it and build again.', { cause }); // Windows locks files in use
  }
}

/** Throws when the addon cannot be compiled. */
export function build(options = {}) {
  const gyp = createRequire(import.meta.url).resolve('node-gyp/bin/node-gyp.js');
  const args = [gyp, options.force ? 'rebuild' : 'build', '--release', `--jobs=${os.availableParallelism()}`];
  // A first build needs its project files as well.
  if (!options.force) args.splice(1, 1, 'configure', 'build');
  if (options.arch) args.push(`--arch=${options.arch}`);
  process.stdout.write('Building the photo engine (about a minute the first time)…\n');
  const result = spawnSync(process.execPath, args, { cwd: here, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (result.status === 0) return install();
  process.stderr.write(`${result.stdout ?? ''}\n${result.stderr ?? ''}\n`);
  const missing = /not found: make|no such file.*(c\+\+|g\+\+)|Could not find any Visual Studio|No Xcode|xcode-select|Could not find any Python/i.test(`${result.stdout}${result.stderr}`);
  throw new Error(
    missing
      ? 'The photo engine needs a C++ compiler and Python 3: Xcode command line tools on a Mac, Visual Studio Build Tools (C++) on Windows, build-essential on Linux.'
      : 'The photo engine did not compile. The compiler output is above.',
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arch = process.argv.includes('--arch') ? process.argv[process.argv.indexOf('--arch') + 1] : undefined;
  const force = process.argv.includes('--force') || (arch !== undefined && arch !== process.arch);
  try {
    if (force || !isBuilt()) build({ force, arch });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
