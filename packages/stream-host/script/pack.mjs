import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withoutZoomResources } from './builder-config.mjs';

// The stream-host package directory (native/, vendor/, script/). The app being packaged is the directory npm runs
// this from (`npm run pack --workspace apps/<app>`): it owns electron-builder.yml, the build output and its bin tools.
const hostDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDirectory = process.cwd();
const require = createRequire(path.join(hostDirectory, 'package.json'));
const appRequire = createRequire(path.join(appDirectory, 'package.json'));
const yaml = require('js-yaml');

function parseOptions(args) {
  if (args.length === 0) return { withoutZoom: false };
  if (args.length === 1 && args[0] === '--without-zoom') return { withoutZoom: true };
  throw new Error('Usage: npm run pack --workspace apps/stream -- [--without-zoom]');
}

function validateNoZoomHost(platform, arch) {
  if (platform === 'win32' && arch === 'x64') return;
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64')) return;
  throw new Error(`The local no-Zoom package supports Windows x64 and macOS x64/arm64, not ${platform}-${arch}.`);
}

function resolveBin(packageName, commandName) {
  const manifestPath = appRequire.resolve(`${packageName}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[commandName];
  if (!entry) throw new Error(`Could not resolve the ${commandName} command from ${packageName}.`);
  return path.resolve(path.dirname(manifestPath), entry);
}

function runNode(executable, args, label) {
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd: appDirectory,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(`${label} failed.`);
    error.exitCode = result.status ?? 1;
    throw error;
  }
}

function createPackPlan(withoutZoom) {
  return [
    { kind: 'script', file: 'prepare-media-engine.mjs', label: 'Stream media engine preparation' },
    { kind: 'script', file: 'prepare-application-audio.mjs', label: 'Stream application-audio preparation' },
    ...(!withoutZoom ? [{ kind: 'script', file: 'prepare-zoom-native.mjs', label: 'Stream Zoom SDK preparation' }] : []),
    { kind: 'bin', packageName: 'electron-vite', commandName: 'electron-vite', args: ['build'], label: 'Stream build' },
    { kind: 'builder', args: ['--dir'], label: 'Stream local package' },
  ];
}

async function createLocalBuilderConfig() {
  const baseConfigPath = path.join(appDirectory, 'electron-builder.yml');
  const baseConfig = yaml.load(await readFile(baseConfigPath, 'utf8'));
  const config = withoutZoomResources(baseConfig);
  const temporaryDirectory = await mkdtemp(path.join(appDirectory, '.pack-config-'));
  const configPath = path.join(temporaryDirectory, 'electron-builder.yml');
  try {
    await writeFile(configPath, yaml.dump(config, { noRefs: true }), 'utf8');
    return { temporaryDirectory, configPath };
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  let temporaryDirectory;
  try {
    const { withoutZoom } = parseOptions(process.argv.slice(2));
    if (withoutZoom) validateNoZoomHost(process.platform, process.arch);
    for (const step of createPackPlan(withoutZoom)) {
      if (step.kind === 'script') {
        runNode(path.join(hostDirectory, 'script', step.file), [], step.label);
      } else if (step.kind === 'bin') {
        runNode(resolveBin(step.packageName, step.commandName), step.args, step.label);
      } else {
        const args = [...step.args];
        if (withoutZoom) {
          const localConfig = await createLocalBuilderConfig();
          temporaryDirectory = localConfig.temporaryDirectory;
          args.push('--config', localConfig.configPath);
        }
        runNode(resolveBin('electron-builder', 'electron-builder'), args, step.label);
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error?.exitCode ?? 1;
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}

export { createPackPlan, parseOptions, validateNoZoomHost };
