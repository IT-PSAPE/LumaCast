// LumaChord end-to-end export check, runnable headless (`npm run e2e:ci` in
// apps/chord). It boots the real export engine inside Electron (hidden
// window, no display interaction), exports a one-second 320x180 MP4, writes
// it to output/playwright/chord-e2e/chord-e2e.mp4, and validates the file
// with a mediabunny probe: container, codec, dimensions, duration, frame count.
// A mediabunny/Chromium upgrade that breaks encoding fails here, not in a
// release. On Linux CI, run under a virtual display (xvfb-run).
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { ALL_FORMATS, FilePathSource, Input } from 'mediabunny';
import { createServer } from 'vite';
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';
import { mediaBunnyPatchPlugin, verifyMediaBunnyPatch } from '../../../../tool/patch-mediabunny.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const outputDir = path.join(root, 'output/playwright/chord-e2e');
const outputFile = path.join(outputDir, 'chord-e2e.mp4');
const workspacePackages = ['ui', 'kernel', 'composition', 'canvas', 'selection', 'markers', 'desktop'];

const EXPECTED = { width: 320, height: 180, fps: 24, durationS: 1, codec: 'avc' };

/** Probes an MP4 on disk and throws on the first thing that is not a valid short lyric video. */
export async function probeMp4(file) {
  const input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(file) });
  try {
    const format = await input.getFormat();
    assert.equal(format.name, 'MP4', `container is ${format.name}, expected MP4`);
    const video = await input.getPrimaryVideoTrack();
    assert.ok(video, 'no video track');
    assert.equal(await video.getCodec(), EXPECTED.codec, 'video codec');
    assert.equal(await video.getDisplayWidth(), EXPECTED.width, 'video width');
    assert.equal(await video.getDisplayHeight(), EXPECTED.height, 'video height');
    const duration = await input.computeDuration();
    assert.ok(Math.abs(duration - EXPECTED.durationS) < 0.1, `duration ${duration}s, expected about ${EXPECTED.durationS}s`);
    const stats = await video.computePacketStats();
    assert.equal(stats.packetCount, EXPECTED.fps * EXPECTED.durationS, 'frame count');
    return { container: format.name, codec: await video.getCodec(), width: EXPECTED.width, height: EXPECTED.height, durationS: duration, frames: stats.packetCount };
  } finally {
    input.dispose();
  }
}

async function run() {
  const patch = verifyMediaBunnyPatch({ rootDir: root });
  const profile = await mkdtemp(path.join(tmpdir(), 'chord-e2e-'));
  let server;
  let app;
  try {
    server = await createServer({
      configFile: false, root, cacheDir: path.join(profile, 'vite-cache'),
      plugins: [mediaBunnyPatchPlugin({ rootDir: root })],
      esbuild: { jsx: 'automatic' },
      resolve: {
        alias: Object.fromEntries(workspacePackages.map((name) => [`@lumacast/${name}`, path.join(root, `packages/${name}/src/index.ts`)])),
        dedupe: ['react', 'react-dom', 'konva', 'react-konva'],
      },
      optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-konva', 'konva', 'zustand', 'zod'] },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, fs: { allow: [root] } },
    });
    await server.listen();
    const { port } = server.httpServer.address();
    const env = {
      ...process.env,
      CHORD_EXPORT_FIXTURE_URL: `http://127.0.0.1:${port}/tests/apps/chord/e2e/e2e.fixture.html`,
      CHORD_EXPORT_FIXTURE_DATA: profile,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const runtime = resolveAppElectron('chord');
    // The launcher is shared with the heavier export smoke test: a hidden window, no preload, sandboxed.
    app = await _electron.launch({
      executablePath: runtime.binaryPath,
      args: [path.join(root, 'tests/apps/chord/renderer/features/export/export.fixture.cjs')],
      env,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

    await page.waitForFunction(() => globalThis.__chordE2E !== undefined, undefined, { timeout: 90_000 });
    const result = await page.evaluate(() => globalThis.__chordE2E);
    assert.equal(result.ok, true, `export failed in the renderer: ${result.error}`);
    assert.deepEqual(errors, [], 'the page logged errors');
    assert.ok(result.litPixels > 50, `an exported frame inside the first cue has no visible lyric text (${result.litPixels} bright pixels)`);
    assert.equal(result.progress.at(-1) !== undefined, true, 'no progress was reported');

    const bytes = Buffer.from(result.base64, 'base64');
    assert.equal(bytes.length, result.bytes, 'bytes were corrupted in transit');
    assert.equal(bytes.subarray(4, 8).toString('latin1'), 'ftyp', 'not an ISO base media file');
    await mkdir(outputDir, { recursive: true });
    await writeFile(outputFile, bytes);

    const probe = await probeMp4(outputFile);
    console.log(JSON.stringify({ ok: true, file: path.relative(root, outputFile), bytes: bytes.length, litPixels: result.litPixels, electron: runtime.version, mediabunnyPatch: patch.fingerprint, probe }));
  } finally {
    try { await app?.close(); }
    finally {
      try { await server?.close(); }
      finally { await rm(profile, { recursive: true, force: true }); }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
