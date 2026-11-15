import { resolveAppElectron } from '../../../../tool/app-electron.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { handleFixtureDialogs } from './ci-support.mjs';

process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const require = createRequire(path.resolve('package.json'));
const streamRequire = createRequire(path.resolve('apps/stream/package.json'));
const { _electron: electron, expect } = require('@playwright/test');
const sharp = streamRequire('sharp');
const { binaryPath: electronBinary, version: electronVersion } = resolveAppElectron('stream');
const outputRoot = path.resolve('output/playwright/toolbar-ux-review');
const assetIds = Object.fromEntries(['pptx', 'slideshow', 'pdf'].map((family) => [family, [1, 2, 3].map(() => crypto.randomUUID())]));
const sourceIds = Object.fromEntries(['pptx', 'slideshow', 'pdf', 'video', 'audio', 'browser', 'group', 'backdrop', 'otherBackdrop'].map((name) => [name, crypto.randomUUID()]));
const sceneIds = { program: crypto.randomUUID(), empty: crypto.randomUUID(), other: crypto.randomUUID() };

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function closeApp(app) {
  if (!app) return;
  const child = app.process();
  let timer;
  await Promise.race([
    app.close().catch(() => undefined),
    new Promise((resolve) => { timer = setTimeout(() => { child.kill('SIGTERM'); resolve(); }, 5000); }),
  ]);
  clearTimeout(timer);
}

function environment() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  return env;
}

async function makeVideo(runRoot) {
  const bootstrap = path.join(runRoot, 'media-generator.cjs');
  await fs.writeFile(bootstrap, `const {app,BrowserWindow}=require('electron');app.setPath('appData',${JSON.stringify(path.join(runRoot, 'generator-data'))});app.whenReady().then(()=>{const window=new BrowserWindow({show:false,width:320,height:180,webPreferences:{contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});window.loadURL('about:blank');});`);
  const app = await electron.launch({ executablePath: electronBinary, args: [bootstrap], env: environment() });
  try {
    const page = await app.firstWindow();
    handleFixtureDialogs(page);
    const bytes = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 180;
      const context = canvas.getContext('2d');
      const stream = canvas.captureStream(12);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      const chunks = [];
      let frame = 0;
      const draw = setInterval(() => {
        context.fillStyle = frame++ % 2 ? '#4d6eaa' : '#27466a';
        context.fillRect(0, 0, 320, 180);
      }, 80);
      const complete = new Promise((resolve, reject) => {
        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = reject;
        recorder.onstop = async () => resolve(Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())));
      });
      recorder.start(100);
      setTimeout(() => { recorder.stop(); clearInterval(draw); stream.getTracks().forEach((track) => track.stop()); }, 1200);
      return complete;
    });
    return Buffer.from(bytes);
  } finally { await closeApp(app); }
}

function source(id, name, kind, transform, extras = {}) {
  return { id, name, kind, visible: true, muted: true, volume: 1, transform, ...extras };
}

function projectFor(browserUrl, videoId, audioId) {
  const images = (family) => assetIds[family].map((assetId, index) => ({ assetId, assetExtension: 'png', name: `Page ${index + 1}` }));
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  return {
    version: 1,
    output: {
      baseWidth: 1920, baseHeight: 1080, width: 1920, height: 1080, frameRate: 30,
      streamVideoBitrateKbps: 6000, streamAudioBitrateKbps: 160, streamAudioTrack: 1,
      streamRateControl: 'cbr', streamVideoEncoder: 'libopenh264', streamEncoderQuality: 60,
      streamHardwareEncoding: false, streamKeyframeIntervalSeconds: 2,
      recordingVideoBitrateKbps: 8000, recordingAudioBitrateKbps: 160, recordingAudioTracks: [1],
      recordingContainer: 'webm', recordingRateControl: 'cbr', recordingVideoEncoder: 'libopenh264',
      recordingEncoderQuality: 60, recordingHardwareEncoding: false, recordingKeyframeIntervalSeconds: 2,
    },
    studioMode: true, activeSceneId: sceneIds.program, liveSceneId: sceneIds.program,
    hotkeys: { toggleStreaming: 'Control+Alt+F9', toggleRecording: 'Control+Alt+F10', toggleReplayBuffer: 'Control+Alt+F11', saveReplay: 'Control+Alt+F12' },
    sceneSwitchHotkeys: {}, sourceVisibilityHotkeys: {},
    scenes: [
      { id: sceneIds.program, name: 'Program Scene', sources: [
        source(sourceIds.backdrop, 'Program Backdrop', 'color', bounds, { color: '#16191f' }),
        source(sourceIds.pptx, 'Program PPTX', 'presentation', { x: 0, y: 0, width: 960, height: 540 }, { presentationSlides: images('pptx'), slideIndex: 0 }),
        source(sourceIds.slideshow, 'Image Slideshow', 'slideshow', { x: 960, y: 0, width: 960, height: 540 }, { slideshowImages: images('slideshow'), slideIndex: 0, slideshowAutoAdvance: false }),
        source(sourceIds.group, 'Capture group', 'group', bounds, { children: [
          source(sourceIds.pdf, 'Grouped PDF', 'presentation', { x: 0, y: 540, width: 640, height: 360 }, { presentationSlides: images('pdf'), slideIndex: 0 }),
          source(sourceIds.video, 'Grouped Video', 'media', { x: 640, y: 540, width: 640, height: 360 }, { assetId: videoId, assetExtension: 'webm', mediaKind: 'video', loop: true, restartPlaybackWhenActive: false }),
          source(sourceIds.browser, 'Grouped Browser', 'browser', { x: 1280, y: 540, width: 640, height: 360 }, { url: browserUrl, browserAudioEnabled: false }),
        ] }),
      ] },
      { id: sceneIds.empty, name: 'Empty Preview', sources: [] },
      { id: sceneIds.other, name: 'Other Preview', sources: [
        source(sourceIds.otherBackdrop, 'Other Backdrop', 'color', bounds, { color: '#524468' }),
        source(sourceIds.audio, 'Audio Cue', 'media', bounds, { assetId: audioId, assetExtension: 'wav', mediaKind: 'audio', loop: true }),
      ] },
    ],
  };
}

async function sampleProgram(page) {
  return page.locator('.program-panel canvas').evaluate((canvas) => [...canvas.getContext('2d').getImageData(Math.round(canvas.width * 800 / 1920), Math.round(canvas.height * 400 / 1080), 1, 1).data].slice(0, 3));
}

async function imageCount(page, family) {
  return page.evaluate((ids) => (window.__toolbarImages ?? []).filter((image) => ids.some((id) => (image.getAttribute('src') ?? '').includes(`${id}.png`))).length, assetIds[family]);
}

async function browserCount(app, browserUrl) {
  return app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed() && window.webContents.getURL().startsWith(url)).length, browserUrl);
}

async function chooseStageSource(page, name, kind, scope) {
  await page.getByRole('combobox', { name: 'Stage source', exact: true }).click();
  await page.getByRole('option', { name: `${name}, ${kind}, ${scope}`, exact: true }).click();
}

async function chooseSlides(page, name) {
  await page.getByRole('combobox', { name: 'Stage source', exact: true }).click();
  const safeName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await page.getByRole('option', { name: new RegExp(`^${safeName}, (?:Presentation|Slideshow), (?:Program and Preview|Program|Preview)$`) }).click();
  await expect(page.getByRole('group', { name: 'Slides', exact: true })).toHaveAttribute('title', name);
}

async function expectPage(page, number) {
  await expect(page.getByRole('status', { name: `Slide ${number} of 3`, exact: true })).toBeVisible();
}

async function setVisible(page, name, visible) {
  const eye = page.getByRole('button', { name: `Visible ${name}`, exact: true });
  if ((await eye.getAttribute('aria-pressed')) !== String(visible)) await eye.click();
  await expect(eye).toHaveAttribute('aria-pressed', String(visible));
}

async function layout(page, width, runRoot) {
  await page.setViewportSize({ width, height: width === 1560 ? 960 : 650 });
  const geometry = await page.evaluate(() => {
    const button = (name) => [...document.querySelectorAll('button')].find((element) => element.getAttribute('aria-label') === name || element.textContent.trim() === name);
    const bounds = (element) => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    const studio = button('Studio Mode'), projector = button('Open program projector'), settings = button('Open settings');
    const toolbar = document.querySelector('[role=toolbar][aria-label="Program controls"]');
    const counter = toolbar.querySelector('[role=status]');
    const groups = [...toolbar.querySelectorAll(':scope > [data-toolbar-group]')];
    const transition = groups[0];
    const sourceGroup = toolbar.querySelector('[data-testid="stage-source-controls"]');
    const selector = toolbar.querySelector('[data-testid="stage-source-selector"]');
    const transport = toolbar.querySelector('[data-testid="stage-source-transport"]');
    const labelStyles = [...document.querySelectorAll('.stage-panel .stage-label > span')].map((element) => {
      const style = getComputedStyle(element);
      return { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, letterSpacing: style.letterSpacing };
    });
    return {
      studio: bounds(studio), projector: bounds(projector), settings: bounds(settings),
      inHeader: [studio, projector, settings].every((element) => !!element.closest('header')),
      toolbar: bounds(toolbar), transition: bounds(transition), sourceGroup: bounds(sourceGroup), selector: bounds(selector),
      transport: bounds(transport), counter: bounds(counter), toolbarText: toolbar.innerText,
      selectedScopeDots: [...sourceGroup.querySelectorAll('[role="img"]')].map((element) => element.getAttribute('aria-label')),
      headingDots: [...document.querySelectorAll('.stage-panel .stage-label [role="img"]')].map((element) => element.getAttribute('aria-label')),
      labelStyles,
      titleBarActions: document.querySelector('header [data-slot=end]')?.innerText ?? '',
    };
  });
  assert.equal(geometry.inHeader, true, 'Studio, projector, and Settings must be in the title bar.');
  assert.ok(geometry.studio.right <= geometry.projector.left && geometry.projector.right <= geometry.settings.left, 'Title-bar actions overlap or have the wrong order.');
  assert.ok(geometry.settings.right <= width && geometry.studio.top >= 0 && geometry.settings.bottom <= 40, 'Title-bar actions exceed their bounds.');
  assert.ok(geometry.counter.right <= geometry.toolbar.right && geometry.counter.right >= geometry.toolbar.right - 20, 'Slide controls are not at the far right of the toolbar.');
  assert.ok(geometry.transition.left >= geometry.toolbar.left && geometry.transition.left <= geometry.toolbar.left + 8, 'Transition controls are not at the far left of the toolbar.');
  assert.ok(geometry.transition.right < geometry.selector.left && geometry.selector.right < geometry.transport.left, 'The shared selector and selected transport are out of order.');
  assert.ok(geometry.transport.right <= geometry.toolbar.right && geometry.transport.right >= geometry.counter.right - 12, 'The selected transport does not finish at the far right of the toolbar.');
  assert.deepEqual(geometry.selectedScopeDots.sort(), ['Preview', 'Program'], 'The shared slide selection must show both Preview and Program scopes.');
  assert.deepEqual(geometry.headingDots.sort(), ['Preview', 'Program'], 'Both monitor headings must carry their accessible Preview/Program dot.');
  assert.equal(new Set(geometry.labelStyles.map((style) => JSON.stringify(style))).size, 1, 'Preview and Program headings must share label typography.');
  assert.ok(!/\d+\s*%/.test(geometry.toolbarText), 'The percentage indicator remains in the toolbar.');
  await page.screenshot({ path: path.join(runRoot, `toolbar-${width}.png`) });
  return geometry;
}

async function verifySourceTransportFit(page, label) {
  const geometry = await page.evaluate(() => {
    const bounds = (element) => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right }; };
    const toolbar = document.querySelector('[data-testid="stage-toolbar"]');
    const sourceControls = toolbar.querySelector('[data-testid="stage-source-controls"]');
    return {
      toolbar: bounds(toolbar),
      sourceControls: bounds(sourceControls),
      selector: bounds(toolbar.querySelector('[data-testid="stage-source-selector"]')),
      transport: bounds(toolbar.querySelector('[data-testid="stage-source-transport"]')),
    };
  });
  assert.ok(geometry.sourceControls.left >= geometry.toolbar.left && geometry.sourceControls.right <= geometry.toolbar.right,
    `${label} controls overflow the stage toolbar at the current width.`);
  assert.ok(geometry.selector.left >= geometry.toolbar.left && geometry.selector.right < geometry.transport.left
    && geometry.transport.right <= geometry.toolbar.right, `${label} source selector and transport are clipped or out of order.`);
  return geometry;
}

async function main() {
  const runRoot = path.join(outputRoot, `run-${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`);
  await fs.mkdir(runRoot, { recursive: true });
  const server = http.createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><body style="background:#273e6b;color:white;font:32px sans-serif">Grouped browser fixture</body>');
  });
  const browserUrl = `http://127.0.0.1:${await listen(server)}/fixture`;
  server.unref();
  const media = path.join(runRoot, 'app-data/LumaStream/media');
  await fs.mkdir(media, { recursive: true });
  const colors = ['#d73030', '#2eb457', '#3160d6'];
  for (const ids of Object.values(assetIds)) for (let index = 0; index < ids.length; index += 1) {
    await sharp({ create: { width: 960, height: 540, channels: 4, background: colors[index] } }).png().toFile(path.join(media, `${ids[index]}.png`));
  }
  const videoId = crypto.randomUUID();
  const videoBytes = process.env.LUMASTREAM_TOOLBAR_VIDEO_FIXTURE
    ? await fs.readFile(process.env.LUMASTREAM_TOOLBAR_VIDEO_FIXTURE)
    : await makeVideo(runRoot);
  await fs.writeFile(path.join(media, `${videoId}.webm`), videoBytes);
  const audioId = crypto.randomUUID();
  // One second of silent, mono, 16-bit PCM keeps the fixture independent of audio devices.
  const audio = Buffer.alloc(44 + 48000 * 2);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(48000, 24);
  audio.writeUInt32LE(96000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  await fs.writeFile(path.join(media, `${audioId}.wav`), audio);
  await fs.writeFile(path.join(runRoot, 'app-data/LumaStream/scene-collection.json'), JSON.stringify(projectFor(browserUrl, videoId, audioId)));
  const bootstrap = path.join(runRoot, 'bootstrap.cjs');
  await fs.writeFile(bootstrap, `const {app}=require('electron');app.setPath('appData',${JSON.stringify(path.join(runRoot, 'app-data'))});require(${JSON.stringify(path.resolve('apps/stream/out/main/index.js'))});`);
  const app = await electron.launch({ executablePath: electronBinary, args: [`--remote-debugging-port=${await freePort()}`, '--autoplay-policy=no-user-gesture-required', bootstrap], env: environment(), timeout: 30000 });
  const rendererErrors = [], checks = [], measurements = {};
  let page;
  try {
    page = await app.firstWindow();
    handleFixtureDialogs(page);
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    page.on('console', (entry) => { if (entry.type() === 'error') rendererErrors.push(entry.text()); });
    await page.addInitScript(() => {
      window.__toolbarImages = [];
      window.Image = new Proxy(window.Image, { construct(target, args) { const image = Reflect.construct(target, args); window.__toolbarImages.push(image); return image; } });
      window.__toolbarMediaTrace = [];
      const ids = new WeakMap();
      let sequence = 0;
      const record = (kind, element, extra = {}) => {
        if (!(element instanceof HTMLVideoElement)) return;
        if (!ids.has(element)) {
          ids.set(element, ++sequence);
          for (const event of ['loadedmetadata', 'loadeddata', 'canplay', 'seeking', 'seeked', 'emptied', 'error', 'play', 'pause']) element.addEventListener(event, () => record(event, element));
        }
        if (window.__toolbarMediaTrace.length >= 400) return;
        window.__toolbarMediaTrace.push({ kind, node: ids.get(element), at: performance.now(), time: element.currentTime,
          paused: element.paused, readyState: element.readyState, duration: String(element.duration), isConnected: element.isConnected,
          dataset: { ...element.dataset }, src: element.getAttribute('src'), currentSrc: element.currentSrc,
          seekable: Array.from({ length: element.seekable.length }, (_, index) => [element.seekable.start(index), element.seekable.end(index)]),
          ...extra });
      };
      const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { ...time, set(value) { record('seek-request', this, { value }); time.set.call(this, value); record('seek-applied', this, { value }); } });
      for (const property of ['src', 'srcObject']) {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, property);
        Object.defineProperty(HTMLMediaElement.prototype, property, { ...descriptor, set(value) {
          record(`${property}-before`, this, { value: value === null ? null : String(value) });
          descriptor.set.call(this, value);
          record(`${property}-after`, this, { value: value === null ? null : String(value) });
        } });
      }
      for (const method of ['pause', 'load']) {
        const original = HTMLMediaElement.prototype[method];
        HTMLMediaElement.prototype[method] = function (...args) { record(`${method}-before`, this); const result = original.apply(this, args); record(`${method}-after`, this); return result; };
      }
    });
    await page.reload();
    await page.getByRole('button', { name: 'Program Scene', exact: true }).waitFor();
    await expect.poll(() => imageCount(page, 'pptx')).toBe(3);
    await expect.poll(() => browserCount(app, browserUrl)).toBe(1);
    await chooseSlides(page, 'Program PPTX');
    await page.getByRole('button', { name: 'Next slide', exact: true }).click();
    await expectPage(page, 2);
    measurements.wide = await layout(page, 1560, runRoot);
    measurements.narrow = await layout(page, 960, runRoot);
    checks.push('Studio/projector and Settings stay aligned; the transition controls, shared source picker and selected slide transport fit at 1560px and the 960px app minimum');

    const stageSource = page.getByRole('combobox', { name: 'Stage source', exact: true });
    await stageSource.click();
    await page.screenshot({ path: path.join(runRoot, 'toolbar-source-picker-open.png') });
    const programVideoOption = page.getByRole('option', { name: 'Grouped Video, Video, Program', exact: true });
    const previewVideoOption = page.getByRole('option', { name: 'Grouped Video, Video, Preview', exact: true });
    await expect(programVideoOption.getByRole('img', { name: 'Program', exact: true })).toBeVisible();
    await expect(previewVideoOption.getByRole('img', { name: 'Preview', exact: true })).toBeVisible();
    assert.equal(await programVideoOption.locator('svg').count(), 1, 'The Program video option must show its type icon.');
    assert.equal(await previewVideoOption.locator('svg').count(), 1, 'The Preview video option must show its type icon.');
    await previewVideoOption.click();
    const mediaControls = page.getByTestId('stage-media-transport');
    measurements.previewVideoToolbar = await verifySourceTransportFit(page, 'Preview video');
    const video = page.locator(`video[data-stage-source="${sourceIds.video}"]:not([data-stage-preview-runtime-source])`);
    const previewVideo = page.locator(`video[data-stage-preview-runtime-source]`);
    await expect(mediaControls.getByRole('button', { name: 'Play Preview', exact: true })).toBeEnabled();
    await video.evaluate((element) => { element.pause(); element.currentTime = 0.3; });
    await expect.poll(() => video.evaluate((element) => element.paused && Math.abs(element.currentTime - 0.3) < 0.1)).toBe(true);
    const programTimeBeforePreviewSeek = await video.evaluate((element) => element.currentTime);
    await mediaControls.getByRole('button', { name: 'Play Preview', exact: true }).click();
    await expect(previewVideo).toHaveCount(1);
    await expect.poll(() => previewVideo.evaluate((element) => element.readyState >= 2 && !element.paused)).toBe(true);
    await expect.poll(() => previewVideo.evaluate((element) => element.muted && element.volume === 0)).toBe(true);
    const previewSeek = mediaControls.getByRole('slider', { name: 'Preview video position', exact: true });
    await expect(previewSeek).toBeEnabled();
    await previewSeek.focus();
    await previewSeek.press('End');
    await expect.poll(() => previewVideo.evaluate((element) => element.currentTime > 0.5)).toBe(true);
    await expect.poll(() => video.evaluate((element, position) => element.paused && Math.abs(element.currentTime - position) <= 0.1, programTimeBeforePreviewSeek)).toBe(true);
    await chooseStageSource(page, 'Grouped Video', 'Video', 'Program');
    measurements.programVideoToolbar = await verifySourceTransportFit(page, 'Program video');
    await expect(mediaControls.getByRole('button', { name: 'Play media', exact: true })).toBeEnabled();
    await expect.poll(() => mediaControls.getByTestId('stage-media-time').getAttribute('aria-label'))
      .toMatch(/^Program video \d+:\d{2} of \d+:\d{2}$/);
    await mediaControls.getByRole('button', { name: 'Play media', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => !element.paused)).toBe(true);
    await mediaControls.getByRole('button', { name: 'Pause media', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await mediaControls.getByRole('button', { name: 'Restart media', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(false);
    await mediaControls.getByRole('button', { name: 'Stop media', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused && element.currentTime === 0)).toBe(true);
    await mediaControls.getByRole('button', { name: 'Play media', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(false);
    checks.push('The shared picker shows type/scope indicators; Preview video audition and seeking remain isolated from the on-air Program transport.');

    await page.getByRole('button', { name: 'Empty Preview', exact: true }).click();
    await chooseSlides(page, 'Program PPTX');
    await page.getByRole('button', { name: 'Next slide', exact: true }).click();
    await expectPage(page, 3);
    await expect.poll(() => sampleProgram(page)).toEqual([49, 96, 214]);
    await page.screenshot({ path: path.join(runRoot, 'empty-preview-live-target.png') });
    await page.getByRole('button', { name: 'Other Preview', exact: true }).click();
    await chooseStageSource(page, 'Audio Cue', 'Audio', 'Preview');
    measurements.previewAudioToolbar = await verifySourceTransportFit(page, 'Preview audio');
    await expect(mediaControls.getByRole('button', { name: 'Play Preview', exact: true })).toBeEnabled();
    await mediaControls.getByRole('button', { name: 'Play Preview', exact: true }).click();
    const previewAudio = page.locator(`audio[data-stage-preview-runtime-source]`);
    await expect(previewAudio).toHaveCount(1);
    await expect.poll(() => previewAudio.evaluate((element) => element.readyState >= 2 && !element.paused)).toBe(true);
    await expect.poll(() => previewAudio.evaluate((element) => element.muted && element.volume === 0)).toBe(true);
    const audioSeek = mediaControls.getByRole('slider', { name: 'Preview audio position', exact: true });
    await expect(audioSeek).toBeEnabled();
    await audioSeek.focus();
    await audioSeek.press('End');
    await expect.poll(() => previewAudio.evaluate((element) => element.currentTime >= 0.8)).toBe(true);
    await mediaControls.getByRole('button', { name: 'Stop Preview', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(false);
    await page.getByRole('treeitem').filter({ hasText: 'Other Backdrop' }).click();
    await chooseSlides(page, 'Program PPTX');
    await page.getByRole('button', { name: 'Previous slide', exact: true }).click();
    await expectPage(page, 2);
    await page.getByRole('button', { name: 'Program Scene', exact: true }).click();
    await page.getByRole('treeitem').filter({ hasText: 'Image Slideshow' }).click();
    await expect(page.getByRole('group', { name: 'Slides', exact: true })).toHaveAttribute('title', 'Program PPTX');
    checks.push('Explicit Program PPTX target persists through Preview changes and unrelated source-row selection; arrows still change Program pixels');

    await setVisible(page, 'Program PPTX', false);
    await expectPage(page, 2);
    await expect.poll(() => imageCount(page, 'pptx')).toBe(3);
    await expect.poll(() => sampleProgram(page)).toEqual([46, 180, 87]);
    await page.screenshot({ path: path.join(runRoot, 'studio-hide-staged.png') });
    await page.getByRole('button', { name: 'Transition scene', exact: true }).click();
    await expect.poll(() => imageCount(page, 'pptx')).toBe(0);
    await expect.poll(() => page.evaluate(() => document.querySelector('[role=group][aria-label="Slides"]')?.getAttribute('title') ?? null)).not.toBe('Program PPTX');
    checks.push('Studio visibility edits retain Program/resources until Transition, then release a fully hidden deck');
    await setVisible(page, 'Program PPTX', true);
    await chooseSlides(page, 'Program PPTX');
    await expectPage(page, 2);
    await page.getByRole('button', { name: 'Transition scene', exact: true }).click();
    await expect.poll(() => sampleProgram(page)).toEqual([46, 180, 87]);
    await expect(page.getByRole('button', { name: 'Studio Mode', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Studio Mode', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Studio Mode', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await setVisible(page, 'Program PPTX', false);
    await expect.poll(() => imageCount(page, 'pptx')).toBe(0);
    await page.getByRole('combobox', { name: 'Stage source', exact: true }).click();
    await expect(page.getByRole('option', { name: /^Program PPTX, Presentation,/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await setVisible(page, 'Program PPTX', true);
    await chooseSlides(page, 'Program PPTX');
    await expectPage(page, 2);
    checks.push('Direct-mode hide excludes the deck from toolbar choices and releases image resources; unhide preserves its current page');

    await chooseSlides(page, 'Grouped PDF');
    await page.getByRole('button', { name: 'Next slide', exact: true }).click();
    await expectPage(page, 2);
    await page.getByRole('treeitem').filter({ hasText: 'Grouped Video' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Properties', exact: true }).click();
    const videoProperties = page.getByRole('dialog', { name: 'Source Properties', exact: true });
    await videoProperties.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await video.evaluate((element) => { element.currentTime = 0.65; });
    await expect.poll(() => video.evaluate((element) => element.readyState >= 2 && !element.seeking && element.currentTime >= 0.4)).toBe(true);
    measurements.pausedVideo = await video.evaluate((element) => ({ currentTime: element.currentTime, paused: element.paused, ended: element.ended }));
    assert.ok(measurements.pausedVideo.currentTime >= 0.4, 'Pause far enough from zero to distinguish a restored playhead from a fresh player.');
    await page.screenshot({ path: path.join(runRoot, 'paused-video-properties.png') });
    await videoProperties.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await setVisible(page, 'Capture group', false);
    await expect.poll(() => imageCount(page, 'pdf')).toBe(0);
    await expect(page.locator('video[data-stage-runtime-source]')).toHaveCount(0);
    await expect.poll(() => browserCount(app, browserUrl)).toBe(0);
    await page.screenshot({ path: path.join(runRoot, 'direct-group-hidden.png') });
    await setVisible(page, 'Capture group', true);
    await expect.poll(() => imageCount(page, 'pdf')).toBe(3);
    await expect(page.locator('video[data-stage-runtime-source]')).toHaveCount(1);
    await expect.poll(() => browserCount(app, browserUrl)).toBe(1);
    await expect.poll(() => video.evaluate((element, position) => element.readyState >= 2 && element.paused && !element.seeking && Math.abs(element.currentTime - position) <= 0.25, measurements.pausedVideo.currentTime)).toBe(true);
    measurements.restoredPausedVideo = await video.evaluate((element) => ({ currentTime: element.currentTime, paused: element.paused, ended: element.ended }));
    await chooseSlides(page, 'Grouped PDF');
    await expectPage(page, 2);
    await page.screenshot({ path: path.join(runRoot, 'group-restored-cursor.png') });
    checks.push('Hidden group ancestors release child slide images, DOM video, and native browser session; unhide restores resources and preserves the slide cursor');
    await setVisible(page, 'Capture group', false);
    await expect(video).toHaveCount(0);
    await expect.poll(() => browserCount(app, browserUrl)).toBe(0);
    await setVisible(page, 'Capture group', true);
    await expect(video).toHaveCount(1);
    await expect.poll(() => video.evaluate((element, position) => element.readyState >= 2 && element.paused && !element.seeking && Math.abs(element.currentTime - position) <= 0.25, measurements.pausedVideo.currentTime)).toBe(true);
    measurements.restoredAgainPausedVideo = await video.evaluate((element) => ({ currentTime: element.currentTime, paused: element.paused, ended: element.ended }));
    checks.push('Properties Pause survives two group hide/unhide DOM-player evictions at the same position within 0.25 seconds');
    await page.getByRole('button', { name: 'Other Preview', exact: true }).click();
    const audioElement = page.locator(`audio[data-stage-source="${sourceIds.audio}"][data-stage-runtime-source]`);
    await chooseStageSource(page, 'Audio Cue', 'Audio', 'Program');
    measurements.programAudioToolbar = await verifySourceTransportFit(page, 'Program audio');
    await expect.poll(() => mediaControls.getByTestId('stage-media-time').getAttribute('aria-label'))
      .toMatch(/^Program audio \d+:\d{2} of \d+:\d{2}$/);
    await mediaControls.getByRole('button', { name: 'Stop media', exact: true }).click();
    await expect.poll(() => audioElement.evaluate((element) => element.paused && element.currentTime === 0)).toBe(true);
    await expect(page.getByRole('button', { name: 'Studio Mode', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Empty Preview', exact: true }).click();
    await expect(page.getByTestId('stage-source-controls')).toHaveCount(0);
    checks.push('Preview audio audition stays isolated; Program audio uses the on-air transport and leaves the picker when out of scope');
    assert.deepEqual(rendererErrors, []);
    const summary = { passed: true, electronVersion, runRoot, renderer: await page.locator('script[type=module]').getAttribute('src'), checks, measurements, rendererErrors };
    await fs.writeFile(path.join(runRoot, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    const failure = { passed: false, runRoot, error: String(error), checks, measurements, rendererErrors };
    if (page) {
      await page.screenshot({ path: path.join(runRoot, 'failure.png') }).catch(() => undefined);
      failure.body = await page.locator('body').innerText().catch(() => '');
      failure.media = await page.locator('video[data-stage-runtime-source]').evaluateAll((elements) => elements.map((element) => ({
        currentTime: element.currentTime, paused: element.paused, ended: element.ended, seeking: element.seeking,
        readyState: element.readyState, duration: String(element.duration), src: element.getAttribute('src'),
        seekable: Array.from({ length: element.seekable.length }, (_, index) => [element.seekable.start(index), element.seekable.end(index)]),
        buffered: Array.from({ length: element.buffered.length }, (_, index) => [element.buffered.start(index), element.buffered.end(index)]),
      }))).catch(() => []);
      failure.mediaTrace = await page.evaluate(() => window.__toolbarMediaTrace ?? []).catch(() => []);
    }
    await fs.writeFile(path.join(runRoot, 'failure.json'), JSON.stringify(failure, null, 2));
    console.error(JSON.stringify(failure, null, 2));
    throw error;
  } finally { await closeApp(app); await new Promise((resolve) => server.close(resolve)); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
