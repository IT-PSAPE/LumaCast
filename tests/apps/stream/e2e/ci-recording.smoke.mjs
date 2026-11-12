// Headless CI smoke for Stream: no capture hardware, no network, no audio device.
// Seeds a synthetic scene (two colour sources), records the program output to a
// temp folder, exercises Pause/Resume/Stop in the Controls dock, and verifies the
// saved WebM. Run through `npm run e2e:ci --workspace apps/stream`; on Linux CI
// wrap it in xvfb-run. Set LUMASTREAM_E2E_SCREENSHOTS=<dir> to keep screenshots.
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const playwrightRequire = createRequire(path.resolve('package.json'));
const { _electron: electron, expect } = playwrightRequire('@playwright/test');
const { binaryPath: electronBinary } = resolveAppElectron('stream');

const sceneId = crypto.randomUUID();
const screenshotDirectory = process.env.LUMASTREAM_E2E_SCREENSHOTS ? path.resolve(process.env.LUMASTREAM_E2E_SCREENSHOTS) : null;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function makeProject() {
  const colorSource = (name, x, color) => ({
    id: crypto.randomUUID(), name, kind: 'color', visible: true, muted: false, volume: 1, color,
    transform: { x, y: 200, width: 640, height: 400, rotation: 0 },
  });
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
    activeSceneId: sceneId,
    liveSceneId: sceneId,
    hotkeys: { toggleStreaming: 'Control+Alt+F9', toggleRecording: 'Control+Alt+F10', toggleReplayBuffer: 'Control+Alt+F11', saveReplay: 'Control+Alt+F12' },
    sceneSwitchHotkeys: {},
    sourceVisibilityHotkeys: {},
    scenes: [{ id: sceneId, name: 'CI Scene', sources: [colorSource('Left Panel', 0, '#287b61'), colorSource('Right Panel', 640, '#3556c4')] }],
  };
}

async function seed(runRoot, recordingsDirectory) {
  const appDataPath = path.join(runRoot, 'app-data');
  const dataDirectory = path.join(appDataPath, 'LumaStream');
  const collectionDirectory = path.join(dataDirectory, 'scene-collections');
  await fs.mkdir(collectionDirectory, { recursive: true });
  const collectionId = crypto.randomUUID();
  await fs.writeFile(path.join(collectionDirectory, 'index.json'), JSON.stringify({ version: 1, activeCollectionId: collectionId, collections: [{ id: collectionId, name: 'CI Smoke' }] }));
  await fs.writeFile(path.join(collectionDirectory, `${collectionId}.json`), JSON.stringify(makeProject()));
  await fs.writeFile(path.join(dataDirectory, 'recording-preferences.json'), JSON.stringify({ version: 1, directory: recordingsDirectory, filenameFormat: 'CI %CCYY-%MM-%DD %hh-%mm-%ss' }));
  return appDataPath;
}

async function closeElectron(app, page) {
  // A finished run has nothing live, so a normal close works; after a failure a recording may still be
  // active and the app would raise its live-quit confirmation, so go straight to terminating the process.
  page?.on('dialog', (dialog) => dialog.dismiss().catch(() => undefined));
  const child = app.process();
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

async function shot(page, name) {
  if (!screenshotDirectory) return;
  await fs.mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDirectory, `${name}.png`) });
}

async function main() {
  const runRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lumastream-ci-'));
  const recordingsDirectory = path.join(runRoot, 'recordings');
  await fs.mkdir(recordingsDirectory, { recursive: true });
  const appDataPath = await seed(runRoot, recordingsDirectory);
  const bootstrap = path.join(runRoot, 'bootstrap.cjs');
  await fs.writeFile(bootstrap, `
    const { app } = require('electron');
    app.setPath('appData', ${JSON.stringify(appDataPath)});
    app.setPath('userData', ${JSON.stringify(path.join(runRoot, 'user-data'))});
    require(${JSON.stringify(path.resolve('apps/stream/out/main/index.js'))});
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [`--remote-debugging-port=${await freePort()}`, '--autoplay-policy=no-user-gesture-required', bootstrap];
  if (process.platform === 'linux') args.unshift('--no-sandbox', '--disable-gpu');
  const app = await electron.launch({ executablePath: electronBinary, args, env, timeout: 60000 });
  const rendererErrors = [];
  let failure = null;
  let page;
  try {
    page = await app.firstWindow();
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.program-panel .stage-surface').waitFor({ timeout: 60000 });
    await expect(page.locator('[role="treeitem"]').filter({ hasText: 'Left Panel' })).toBeVisible();
    await expect(page.getByText('OFF AIR')).toBeVisible();
    await shot(page, 'idle');

    const dock = page.locator('.controls-dock');
    // Keyboard path: the focused Record button is replaced by Pause, and focus must follow it (not drop to BODY).
    await dock.getByRole('button', { name: 'Record', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dock.getByLabel('Recording duration')).toBeVisible({ timeout: 20000 });
    await expect(dock.getByRole('button', { name: 'Pause recording' })).toBeFocused();
    await expect(page.getByText(/^REC \d\d:\d\d:\d\d/).first()).toBeVisible();
    await page.waitForTimeout(2500);
    await shot(page, 'recording');

    await dock.getByRole('button', { name: 'Pause recording' }).click();
    const pausedChip = page.getByText(/^REC PAUSED/);
    await expect(pausedChip).toBeVisible();
    assert.match(await pausedChip.getAttribute('class'), /warning/, 'REC PAUSED is drawn as an amber warning, not the red on-air tally');
    const label = dock.locator('.control-recording-row .control-output-state');
    await expect(label).toHaveText('Paused');
    assert.ok(await label.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), 'The recording row label is not truncated');
    await shot(page, 'paused');

    // Minimum dock width (DOCK_MIN_WIDTHS.controls = 180px): label, clock and both actions must still fit.
    await dock.evaluate((node) => { node.style.maxWidth = '180px'; node.style.width = '180px'; });
    const row = dock.locator('.control-recording-row');
    await expect(row.getByRole('button', { name: 'Resume recording' })).toBeVisible();
    const fits = await row.evaluate((node) => {
      const rowBox = node.getBoundingClientRect();
      const inside = (element) => { const box = element.getBoundingClientRect(); return box.left >= rowBox.left - 1 && box.right <= rowBox.right + 1; };
      const state = node.querySelector('.control-output-state');
      return { label: state.scrollWidth <= state.clientWidth + 1, children: [...node.children].every(inside), width: rowBox.width };
    });
    assert.ok(fits.label && fits.children, `Recording row fits at the minimum dock width: ${JSON.stringify(fits)}`);
    await shot(page, 'paused-narrow');
    await dock.evaluate((node) => { node.style.maxWidth = ''; node.style.width = ''; });

    await dock.getByRole('button', { name: 'Resume recording' }).click();
    await expect(label).toHaveText('Recording');
    await page.waitForTimeout(1500);
    await dock.getByRole('button', { name: 'Stop recording' }).focus();
    await page.keyboard.press('Enter');

    await expect.poll(async () => (await fs.readdir(recordingsDirectory)).filter((name) => name.endsWith('.webm') && !name.startsWith('.')).length, { timeout: 30000 }).toBe(1);
    const [name] = (await fs.readdir(recordingsDirectory)).filter((entry) => entry.endsWith('.webm') && !entry.startsWith('.'));
    const bytes = await fs.readFile(path.join(recordingsDirectory, name));
    assert.ok(bytes.byteLength > 1024, `Recording ${name} has media (${bytes.byteLength} bytes)`);
    assert.equal(bytes.readUInt32BE(0), 0x1a45dfa3, 'Recording starts with the WebM (EBML) header');
    assert.deepEqual((await fs.readdir(recordingsDirectory)).filter((entry) => entry.startsWith('.lumastream')), [], 'No temporary or recovery files are left behind');
    await expect(dock.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
    await expect(dock.getByRole('button', { name: 'Record', exact: true })).toBeFocused({ timeout: 15000 });
    await shot(page, 'stopped');
    assert.deepEqual(rendererErrors, [], 'The renderer reported no uncaught errors');
  } catch (error) {
    failure = error;
    console.error(error);
  } finally {
    await closeElectron(app, page);
    await fs.rm(runRoot, { recursive: true, force: true }).catch(() => undefined);
  }
  if (failure) process.exitCode = 1;
  else console.log('stream e2e:ci smoke passed');
}

await main();
