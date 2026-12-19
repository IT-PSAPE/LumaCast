import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = path.join(repoRoot, 'packages/playback');
const compiler = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run this check using npm run verify:portable');
const { values } = parseArgs({ options: { 'pack-destination': { type: 'string' } } });
const destination = values['pack-destination'] === undefined ? null
  : path.resolve(process.env.INIT_CWD ?? process.cwd(), values['pack-destination']);
const { name, version, description } = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
const tempDir = await mkdtemp(path.join(os.tmpdir(), 'lumacast-playback-portable-'));
const buildDir = path.join(tempDir, 'package');
const tarballDir = path.join(tempDir, 'tarball');
const consumerDir = path.join(tempDir, 'consumer');
const npmEnv = {
  ...process.env,
  npm_config_cache: path.join(tempDir, 'npm-cache'),
};

try {
  await Promise.all([mkdir(buildDir, { recursive: true }), mkdir(tarballDir), mkdir(consumerDir)]);

  execFileSync(process.execPath, [
    compiler,
    path.join(packageDir, 'src/index.ts'),
    '--target', 'ES2022',
    '--module', 'ES2022',
    '--moduleResolution', 'Bundler',
    '--strict',
    '--declaration',
    '--skipLibCheck',
    '--rootDir', path.join(packageDir, 'src'),
    '--outDir', buildDir,
  ], { cwd: repoRoot, stdio: 'inherit' });

  const generatedManifest = {
    name,
    version,
    description,
    private: true,
    type: 'module',
    main: './index.js',
    types: './index.d.ts',
    exports: {
      '.': {
        types: './index.d.ts',
        import: './index.js',
        default: './index.js',
      },
    },
    files: ['*.js', '*.d.ts'],
  };
  await writeFile(path.join(buildDir, 'package.json'), `${JSON.stringify(generatedManifest, null, 2)}\n`);

  const emittedFiles = await readdir(buildDir);
  const codeFiles = emittedFiles.filter((name) => name.endsWith('.js') || name.endsWith('.d.ts'));
  const emittedCode = await Promise.all(codeFiles.map((name) => readFile(path.join(buildDir, name), 'utf8')));
  assert.equal(emittedCode.join('\n').includes('@lumacast/'), false, 'output must not import workspace packages');

  const packOutput = execFileSync(process.execPath, [
    npmCli, 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', tarballDir, buildDir,
  ], { cwd: repoRoot, env: npmEnv, encoding: 'utf8' });
  const [packedArtifact] = JSON.parse(packOutput);
  assert.ok(packedArtifact?.filename, 'npm pack should produce a tarball');
  const tarballPath = path.join(tarballDir, packedArtifact.filename);

  await writeFile(path.join(consumerDir, 'package.json'), `${JSON.stringify({
    name: 'playback-portable-consumer',
    version: '1.0.0',
    private: true,
    type: 'module',
  }, null, 2)}\n`);
  await writeFile(path.join(consumerDir, 'runtime.mjs'), `
import assert from 'node:assert/strict';
import {
  activateOverlayPlayback,
  decideMediaActivation,
  getOverlayRenderLayers,
  projectMediaClockTime,
  resolveAdjacentAssetAllowingUnset,
  shouldSeekMediaClock,
} from '@lumacast/playback';

const overlay = { id: 'overlay-1', animation: { kind: 'none', durationMs: 0 }, label: 'portable' };
const overlays = new Map([[overlay.id, overlay]]);
const entries = activateOverlayPlayback([], overlays, overlay.id, 'single', 0);
const layers = getOverlayRenderLayers(entries, overlays, 0);
assert.equal(layers[0]?.overlay.label, 'portable');
assert.equal(decideMediaActivation({
  wasActive: false, active: true, restartOnEntry: false, playOnEntry: true, ended: false,
}), 'play');
assert.equal(resolveAdjacentAssetAllowingUnset([{ id: 'a' }, { id: 'b' }], 'a', 1)?.id, 'b');
const projectedTime = projectMediaClockTime({
  currentTime: 4, playing: true, ended: false, loop: true, playbackRate: 2, observedAtMs: 10_000,
}, 11_000, 4.2);
assert.ok(projectedTime !== null && Math.abs(projectedTime - 1.8) < 1e-9);
assert.equal(shouldSeekMediaClock(4.16, 0.02, true, 4.2), false);
assert.equal(shouldSeekMediaClock(4.16, 0.02, true), true);
`);
  await writeFile(path.join(consumerDir, 'types.mts'), `
import {
  activateOverlayPlayback,
  getOverlayRenderLayers,
  projectMediaClockTime,
  shouldSeekMediaClock,
  type OverlayPlaybackInput,
  type OverlayRenderLayer,
  type MediaClockProjectionInput,
} from '@lumacast/playback';

interface LocalOverlay extends OverlayPlaybackInput {
  label: string;
}

const overlay: LocalOverlay = {
  id: 'local-overlay',
  animation: { kind: 'none', durationMs: 0 },
  label: 'local consumer field',
};
const overlays = new Map([[overlay.id, overlay]]);
const entries = activateOverlayPlayback([], overlays, overlay.id, 'single', 0);
const layers = getOverlayRenderLayers(entries, overlays, 0);
const label: string = layers[0]!.overlay.label;
const typedLayer: OverlayRenderLayer<LocalOverlay> | undefined = layers[0];
const input: OverlayPlaybackInput = overlay;
const mediaClock: MediaClockProjectionInput = {
  currentTime: 4, playing: true, ended: false, loop: true, playbackRate: 2, observedAtMs: 10_000,
};
const projectedTime: number | null = projectMediaClockTime(mediaClock, 11_000, 4.2);
const shouldSeek: boolean = shouldSeekMediaClock(4.16, 0.02, true, 4.2);
void label;
void typedLayer;
void input;
void projectedTime;
void shouldSeek;
`);
  await writeFile(path.join(consumerDir, 'tsconfig.json'), `${JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      noEmit: true,
    },
    files: ['./types.mts'],
  }, null, 2)}\n`);

  execFileSync(process.execPath, [
    npmCli, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarballPath,
  ], { cwd: consumerDir, env: npmEnv, stdio: 'inherit' });
  execFileSync(process.execPath, ['runtime.mjs'], { cwd: consumerDir, stdio: 'inherit' });
  execFileSync(process.execPath, [compiler, '--project', 'tsconfig.json'], { cwd: consumerDir, stdio: 'inherit' });

  process.stdout.write(`Verified ${packedArtifact.filename}: offline install, Node ESM runtime, and strict NodeNext declarations.\n`);
  if (destination !== null) {
    const output = path.join(destination, packedArtifact.filename);
    await mkdir(destination, { recursive: true });
    await copyFile(tarballPath, output, constants.COPYFILE_EXCL);
    process.stdout.write(`Wrote ${output}\n`);
  }
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
