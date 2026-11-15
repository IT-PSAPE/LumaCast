// Shared helpers for the headless Stream CI smokes (no capture hardware, no network, no audio device).
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const playwrightRequire = createRequire(path.resolve('package.json'));
export const { _electron: electron, expect } = playwrightRequire('@playwright/test');
const { binaryPath: electronBinary } = resolveAppElectron('stream');
const screenshotDirectory = process.env.LUMASTREAM_E2E_SCREENSHOTS ? path.resolve(process.env.LUMASTREAM_E2E_SCREENSHOTS) : null;

export function handleFixtureDialogs(page) {
  page.on('dialog', (dialog) => {
    const settle = dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
    void settle.catch(() => undefined);
  });
}

export function streamSmokeMediaEngine() {
  const vendor = path.resolve('apps/stream/vendor');
  const release = path.join(vendor, 'ffmpeg/bin/ffmpeg');
  const development = process.env.LUMASTREAM_STREAM_DEVELOPMENT_ENGINE === '1' || !existsSync(release);
  return {
    executable: development ? path.join(vendor, 'ffmpeg-development/bin/ffmpeg') : release,
    environment: { LUMASTREAM_STREAM_DEVELOPMENT_ENGINE: development ? '1' : '0' },
  };
}

export async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

export function colorSource(name, x, color) {
  return {
    id: crypto.randomUUID(), name, kind: 'color', visible: true, muted: false, volume: 1, color,
    transform: { x, y: 200, width: 640, height: 400, rotation: 0 },
  };
}

/** A two-scene synthetic project ("Scene A" is live): colour sources only, so nothing needs hardware. */
export function makeTwoSceneProject() {
  const sceneA = crypto.randomUUID();
  const sceneB = crypto.randomUUID();
  return {
    version: 1,
    output: {
      baseWidth: 1280, baseHeight: 720, width: 1280, height: 720, frameRate: 30,
      streamVideoBitrateKbps: 3000, streamAudioBitrateKbps: 160, streamAudioTrack: 1,
      streamRateControl: 'cbr', streamVideoEncoder: 'libopenh264', streamEncoderQuality: 60,
      streamHardwareEncoding: false, streamKeyframeIntervalSeconds: 2,
      recordingVideoBitrateKbps: 2000, recordingAudioBitrateKbps: 160, recordingAudioTracks: [],
      recordingContainer: 'webm', recordingRateControl: 'cbr', recordingVideoEncoder: 'libopenh264',
      recordingEncoderQuality: 60, recordingHardwareEncoding: false, recordingKeyframeIntervalSeconds: 2,
    },
    studioMode: false,
    activeSceneId: sceneA,
    liveSceneId: sceneA,
    hotkeys: { toggleStreaming: 'Control+Alt+F9', toggleRecording: 'Control+Alt+F10', toggleReplayBuffer: 'Control+Alt+F11', saveReplay: 'Control+Alt+F12' },
    sceneSwitchHotkeys: {},
    sourceVisibilityHotkeys: {},
    scenes: [
      { id: sceneA, name: 'Scene A', sources: [colorSource('Left Panel', 0, '#287b61'), colorSource('Right Panel', 640, '#3556c4')] },
      { id: sceneB, name: 'Scene B', sources: [colorSource('Banner', 0, '#c43556')] },
    ],
  };
}

/** Writes a one-collection workspace under `<dataDirectory>/scene-collections`. Returns the collection id. */
export async function seedWorkspace(dataDirectory, project) {
  const collectionDirectory = path.join(dataDirectory, 'scene-collections');
  await fs.mkdir(collectionDirectory, { recursive: true });
  const collectionId = crypto.randomUUID();
  await fs.writeFile(path.join(collectionDirectory, 'index.json'), JSON.stringify({ version: 1, activeCollectionId: collectionId, collections: [{ id: collectionId, name: 'CI Smoke' }] }));
  await fs.writeFile(path.join(collectionDirectory, `${collectionId}.json`), JSON.stringify(project));
  // Keep recordings (and the launch-time recovery scan) out of the real Videos folder.
  const recordingsDirectory = path.join(dataDirectory, '..', 'recordings');
  await fs.mkdir(recordingsDirectory, { recursive: true });
  await fs.writeFile(path.join(dataDirectory, 'recording-preferences.json'), JSON.stringify({ version: 1, directory: recordingsDirectory, filenameFormat: 'CI %CCYY-%MM-%DD %hh-%mm-%ss' }));
  return collectionId;
}

export async function makeRunRoot(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/**
 * Launches the built Stream app with an isolated data directory through the supported
 * `LUMASTREAM_DATA_DIR` override (so this also covers that override end to end).
 */
export async function launchStream(dataDirectory) {
  const env = { ...process.env, LUMASTREAM_DATA_DIR: dataDirectory };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [`--remote-debugging-port=${await freePort()}`, '--autoplay-policy=no-user-gesture-required', path.resolve('apps/stream/out/main/index.js')];
  if (process.platform === 'linux') args.unshift('--no-sandbox', '--disable-gpu');
  return electron.launch({ executablePath: electronBinary, args, env, timeout: 60000 });
}

export async function closeElectron(app, page) {
  page?.on('dialog', (dialog) => dialog.dismiss().catch(() => undefined));
  const child = app.process();
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

export async function shot(page, name) {
  if (!screenshotDirectory) return;
  await fs.mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDirectory, `${name}.png`) });
}
