// Built-Electron smoke for source discovery/reuse, native file drops, and Studio media audition.
// Run only against a built Stream app, for example through the Node 22 executable used by CI.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';
import { closeElectron, expect, freePort, makeTwoSceneProject, seedWorkspace, streamSmokeMediaEngine } from './ci-support.mjs';
import zlib from 'node:zlib';

process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const playwrightRequire = createRequire(path.resolve('package.json'));
const { _electron: electron } = playwrightRequire('@playwright/test');
const { binaryPath: electronBinary } = resolveAppElectron('stream');
const outputRoot = path.resolve('output/playwright/studio-sources-smoke');

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksumInput = Buffer.concat([typeBytes, data]);
  let checksum = 0xffffffff;
  for (const byte of checksumInput) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit += 1) checksum = (checksum & 1) ? (0xedb88320 ^ (checksum >>> 1)) : (checksum >>> 1);
  }
  const checksumBytes = Buffer.alloc(4);
  checksumBytes.writeUInt32BE((checksum ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, typeBytes, data, checksumBytes]);
}

function solidPng([red, green, blue]) {
  const width = 24;
  const height = 24;
  const scanlines = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    scanlines[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      scanlines[offset] = red;
      scanlines[offset + 1] = green;
      scanlines[offset + 2] = blue;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header), pngChunk('IDAT', zlib.deflateSync(scanlines)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function silentWav() {
  const sampleRate = 48000;
  const sampleCount = sampleRate * 30;
  const dataLength = sampleCount * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataLength, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataLength, 40);
  return wav;
}

function onePagePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = 'BT /F1 24 Tf 24 90 Td (Synthetic presentation fixture) Tj ET';
  objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  let document = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(document));
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(document);
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document, 'ascii');
}

function makeProject() {
  const project = makeTwoSceneProject();
  project.studioMode = true;
  for (const scene of project.scenes) scene.sources = [];
  return project;
}

async function launchBuiltStream(dataDirectory) {
  const env = { ...process.env, LUMASTREAM_DATA_DIR: dataDirectory };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [
    `--remote-debugging-port=${await freePort()}`,
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    path.resolve('apps/stream/out/main/index.js'),
  ];
  if (process.platform === 'linux') args.unshift('--no-sandbox', '--disable-gpu');
  return electron.launch({ executablePath: electronBinary, args, env, timeout: 60000 });
}

function makeLongVideoFixture(source, destination) {
  const engine = streamSmokeMediaEngine();
  const result = spawnSync(engine.executable, [
    '-hide_banner', '-loglevel', 'error', '-stream_loop', '4', '-i', source,
    '-t', '30', '-c', 'copy', '-movflags', '+faststart', '-y', destination,
  ], { encoding: 'utf8', env: { ...process.env, ...engine.environment }, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`Could not make a longer synthetic video fixture: ${result.error?.message ?? result.stderr ?? result.status}`);
  }
}

async function readProject(page) {
  const workspace = await page.evaluate(() => window.streamApi.loadProject());
  return workspace.project;
}

async function waitForProject(page, predicate, description) {
  await expect.poll(async () => predicate(await readProject(page)), { timeout: 30000, message: description }).toBe(true);
  return readProject(page);
}

async function addDialog(page) {
  await page.getByRole('button', { name: 'Add source', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Source', exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Filter existing sources' })).toBeFocused();
  return dialog;
}

async function openProperties(page, sourceName) {
  await page.getByRole('treeitem').filter({ hasText: sourceName }).click();
  await page.getByRole('button', { name: 'More source actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Source Properties', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Transform', exact: true })).toBeVisible();
  return dialog;
}

async function setPositionX(dialog, value) {
  const field = dialog.getByLabel('Position X', { exact: true });
  await field.fill(String(value));
  await field.press('Tab');
}

async function closeDialog(page, name) {
  const dialog = page.getByRole('dialog', { name, exact: true });
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

async function selectSourceToReuse(page, filter, sourceText, { activation = 'click' } = {}) {
  const dialog = await addDialog(page);
  const search = page.getByRole('searchbox', { name: 'Filter existing sources' });
  await search.fill(filter);
  const galleryCards = dialog.getByTestId('source-gallery-card');
  const row = await galleryCards.count() > 0
    ? galleryCards.filter({ hasText: sourceText })
    : dialog.getByRole('group', { name: 'Existing sources', exact: true }).getByRole('button').filter({ hasText: sourceText });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(sourceText);
  const selectionMode = await row.getAttribute('aria-pressed') !== null;
  if (activation === 'enter') {
    await row.focus();
    await expect(row).toBeFocused();
    await row.press('Enter');
  } else await row.click();
  if (selectionMode) await dialog.getByRole('button', { name: 'Add selected source', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

async function dispatchNativeFileDrop(page, files, cdp) {
  const target = page.locator('.stage-panel .stage-surface').first();
  const bounds = await target.boundingBox();
  assert.ok(bounds, 'The active Preview canvas is available as a native drop target');
  const x = Math.round(bounds.x + bounds.width / 2);
  const y = Math.round(bounds.y + bounds.height / 2);
  const data = { items: [], files: files.map((file) => path.resolve(file)), dragOperationsMask: 1 };
  await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
  await expect(page.getByTestId('file-drop-overlay')).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('file-drop-scene-name')).toContainText('Adding to Scene A');
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
  await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
  await expect(page.getByTestId('file-drop-overlay')).toHaveCount(0, { timeout: 5000 });
}

async function resizeWindow(app, page, width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
    if (!window) throw new Error('The built Stream window was not available for resizing.');
    window.setSize(size.width, size.height);
  }, { width, height });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThanOrEqual(width - 20);
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(width + 5);
}

async function assertCentered(dialog, page) {
  const { x, y, width, height } = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(Math.abs((x + width / 2) - viewport.width / 2) < 32, `Dialog is horizontally centered: ${JSON.stringify({ x, width, viewport })}`);
  assert.ok(Math.abs((y + height / 2) - viewport.height / 2) < 40, `Dialog is vertically centered: ${JSON.stringify({ y, height, viewport })}`);
}

async function screenshot(page, name) {
  await fs.mkdir(outputRoot, { recursive: true });
  const target = path.join(outputRoot, name);
  await page.screenshot({ path: target });
  return target;
}

async function main() {
  const runRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lumastream-studio-sources-'));
  const dataDirectory = path.join(runRoot, 'data');
  const fixtureDirectory = path.join(runRoot, 'fixtures');
  await fs.mkdir(fixtureDirectory, { recursive: true });
  await seedWorkspace(dataDirectory, makeProject());

  const imageRed = path.join(fixtureDirectory, 'fixture-red.png');
  const imageBlue = path.join(fixtureDirectory, 'fixture-blue.png');
  const imageSingle = path.join(fixtureDirectory, 'fixture-single.png');
  const video = path.join(fixtureDirectory, 'fixture-video.mp4');
  const audio = path.join(fixtureDirectory, 'fixture-silent.wav');
  const presentation = path.join(fixtureDirectory, 'fixture-presentation.pdf');
  const unsupported = path.join(fixtureDirectory, 'fixture-unsupported.txt');
  await Promise.all([
    fs.writeFile(imageRed, solidPng([224, 70, 54])),
    fs.writeFile(imageBlue, solidPng([48, 150, 220])),
    fs.writeFile(imageSingle, solidPng([90, 180, 110])),
    Promise.resolve().then(() => makeLongVideoFixture(path.resolve('tests/apps/cast/main/ndi/fixtures/motion-1080p.mp4'), video)),
    fs.writeFile(audio, silentWav()),
    fs.writeFile(presentation, onePagePdf()),
    fs.writeFile(unsupported, 'synthetic unsupported file'),
  ]);

  const app = await launchBuiltStream(dataDirectory);
  const rendererErrors = [];
  const checks = [];
  const screenshots = [];
  let page;
  let failed = false;
  const cdpSessions = [];
  try {
    page = await app.firstWindow();
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    await page.locator('.program-panel .stage-surface').waitFor({ timeout: 60000 });
    await expect(page.getByRole('button', { name: 'Studio Mode', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.program-panel .stage-label b')).toHaveText('Scene A');

    // The Add Source dialog keeps source types on a narrow left rail and centered at common window sizes.
    await resizeWindow(app, page, 1440, 900);
    let addSource = await addDialog(page);
    const createTypes = addSource.getByRole('region', { name: 'Create source types', exact: true });
    await expect(createTypes).toBeVisible();
    const typeRail = await createTypes.boundingBox();
    assert.ok(typeRail && typeRail.width >= 130 && typeRail.width <= 200, `Create types rail is approximately 160px wide: ${JSON.stringify(typeRail)}`);
    await expect(addSource.getByRole('combobox', { name: 'Source type', exact: true })).toBeVisible();
    await expect(addSource.getByRole('heading', { name: 'Existing sources', exact: true })).toBeVisible();
    for (const kind of ['Display Capture', 'Video Capture Device', 'Image', 'Presentation', 'Media Source', 'Audio File', 'Text', 'Color Source']) {
      await expect(createTypes.getByRole('button', { name: kind, exact: true })).toBeVisible();
    }
    await assertCentered(addSource, page);
    const existingHeading = await addSource.getByRole('heading', { name: 'Existing sources', exact: true }).boundingBox();
    assert.ok(existingHeading && typeRail.x < existingHeading.x, 'Create types sit to the left of the existing-source gallery');
    assert.equal(await addSource.locator('.source-transform-preview-hint').count(), 0, 'Canvas placement guidance stays out of the Add Source dialog');
    screenshots.push(await screenshot(page, 'add-source-normal.png'));
    await resizeWindow(app, page, 1120, 760);
    await assertCentered(addSource, page);
    await expect(createTypes.getByRole('button', { name: 'Presentation', exact: true })).toBeVisible();
    screenshots.push(await screenshot(page, 'add-source-narrow.png'));
    await page.keyboard.press('Escape');
    await expect(addSource).toHaveCount(0);
    checks.push('Add Source has a centered 160px left type rail at normal and narrow sizes');

    // Add an isolated fake camera in the inactive scene so reusing it exercises shared input config without hardware.
    await page.getByRole('button', { name: 'Scene B', exact: true }).click();
    await expect(page.locator('.stage-panel:not(.program-panel) .stage-label b')).toHaveText('Scene B');
    addSource = await addDialog(page);
    await addSource.getByRole('button', { name: 'Video Capture Device', exact: true }).click();
    const cameraPicker = page.getByRole('dialog', { name: 'Select a camera', exact: true });
    await expect(cameraPicker).toBeVisible();
    await cameraPicker.getByRole('checkbox', { name: 'Capture audio', exact: true }).uncheck();
    const fakeDevice = cameraPicker.locator('button').filter({ hasText: /\S/ }).first();
    await expect(fakeDevice).toBeVisible();
    await fakeDevice.click();
    let project = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene B')?.sources.some((source) => source.kind === 'camera') === true, 'fake camera source is saved in Scene B');
    const cameraOriginal = project.scenes.find((scene) => scene.name === 'Scene B').sources.find((source) => source.kind === 'camera');
    const cameraName = cameraOriginal.name;
    const cameraProperties = await openProperties(page, cameraName);
    const placement = cameraProperties.getByRole('group', { name: new RegExp(`^Canvas placement for ${cameraName}`) });
    await expect(placement).toBeVisible();
    await expect(cameraProperties.locator('.source-transform-preview-hint')).toContainText('Drag to position');
    await setPositionX(cameraProperties, 41);
    const cameraEditedProject = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene B')?.sources.find((source) => source.id === cameraOriginal.id)?.transform.x === 41, 'camera placement edit reaches the saved project');
    const cameraEdited = cameraEditedProject.scenes.find((scene) => scene.name === 'Scene B').sources.find((source) => source.id === cameraOriginal.id);
    screenshots.push(await screenshot(page, 'camera-source-properties.png'));
    await closeDialog(page, 'Source Properties');
    checks.push('Source Properties renders Transform and its keyboard placement affordance for a fake camera');

    // Take the camera scene with a Cut, leaving A as Preview for the source and drop work.
    await page.getByRole('combobox', { name: 'Scene transition', exact: true }).click();
    await page.getByRole('option', { name: 'Cut', exact: true }).click();
    await page.getByRole('button', { name: 'Transition scene', exact: true }).click();
    await expect(page.locator('.program-panel .stage-label b')).toHaveText('Scene B');
    await expect(page.locator('.stage-panel:not(.program-panel) .stage-label b')).toHaveText('Scene A');
    screenshots.push(await screenshot(page, 'studio-cut-swap.png'));
    checks.push('Studio Cut promotes the selected Preview scene and swaps the former Program scene into Preview');

    // Reuse the fake camera into A so both source occurrences should share the selected input.
    await selectSourceToReuse(page, cameraName, 'Video Capture Device · Scene B');
    project = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene A')?.sources.some((source) => source.kind === 'camera' && source.name === cameraName) === true, 'camera occurrence is reused into Scene A');
    const cameraClone = project.scenes.find((scene) => scene.name === 'Scene A').sources.find((source) => source.kind === 'camera');
    assert.notEqual(cameraClone.id, cameraOriginal.id, 'Reused camera gets a scene-local source identity');
    assert.equal(cameraClone.deviceId, cameraOriginal.deviceId, 'Reused camera keeps the same selected input device');
    assert.equal(cameraClone.captureResourceId, cameraOriginal.captureResourceId ?? cameraOriginal.id, 'Reused camera keeps the shared capture resource lineage');
    assert.notEqual(cameraClone.transform.x, cameraEdited.transform.x, 'Reused camera placement is initialized independently');
    checks.push('Reused camera keeps the selected fake input and capture resource while receiving a fresh placement');

    // CDP supplies native file paths. Electron's preload webUtils.getPathForFile rejects synthetic File objects.
    const cdp = await page.context().newCDPSession(page);
    cdpSessions.push(cdp);
    await dispatchNativeFileDrop(page, [imageRed, imageBlue, video, audio, presentation, unsupported], cdp);
    project = await waitForProject(page, (value) => {
      const scene = value.scenes.find((candidate) => candidate.name === 'Scene A');
      return scene?.sources.some((source) => source.kind === 'slideshow')
        && scene.sources.some((source) => source.kind === 'media' && source.mediaKind === 'video')
        && scene.sources.some((source) => source.kind === 'media' && source.mediaKind === 'audio')
        && scene.sources.some((source) => source.kind === 'presentation');
    }, 'native file drop creates image, video, audio, and presentation sources');
    const sceneA = project.scenes.find((scene) => scene.name === 'Scene A');
    const slideshow = sceneA.sources.find((source) => source.kind === 'slideshow');
    const videoOriginal = sceneA.sources.find((source) => source.kind === 'media' && source.mediaKind === 'video');
    const audioSource = sceneA.sources.find((source) => source.kind === 'media' && source.mediaKind === 'audio');
    const presentationSource = sceneA.sources.find((source) => source.kind === 'presentation');
    assert.equal(slideshow.slideshowImages.length, 2, 'Dropping two images creates one slideshow with both inputs');
    assert.equal(videoOriginal.name, 'fixture-video');
    assert.equal(audioSource.name, 'fixture-silent');
    assert.equal(presentationSource.name, 'fixture-presentation');
    assert.ok(presentationSource.presentationSlides.length > 0, 'Dropped PDF imports presentation pages');
    await expect(page.getByRole('alert')).toContainText('fixture-unsupported.txt');
    checks.push('Native file-path drop imports two images as one slideshow, plus video, audio, and a PDF presentation; unsupported file reports an error');

    await dispatchNativeFileDrop(page, [imageSingle], cdp);
    project = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene A')?.sources.some((source) => source.kind === 'image' && source.name === 'fixture-single') === true, 'a single dropped image remains an Image source');
    const singleImageSource = project.scenes.find((scene) => scene.name === 'Scene A').sources.find((source) => source.kind === 'image');
    assert.equal(singleImageSource.name, 'fixture-single');
    checks.push('A single native image drop creates one Image source instead of a slideshow');

    addSource = await addDialog(page);
    const galleryCards = addSource.getByTestId('source-gallery-card');
    const imageCard = galleryCards.filter({ hasText: 'Image Slideshow' });
    const imagePreview = imageCard.locator('.sources-add-modal__preview');
    await expect(imageCard).toHaveCount(1);
    await expect(imagePreview).toHaveAttribute('data-preview-kind', 'image');
    await imageCard.scrollIntoViewIfNeeded();
    const imageThumb = imagePreview.locator('img, video, canvas').first();
    await expect(imageThumb).toBeVisible();
    await expect.poll(() => imageThumb.evaluate((element) => element instanceof HTMLImageElement ? element.complete && element.naturalWidth > 0 : element instanceof HTMLCanvasElement ? element.width > 0 && element.height > 0 : element instanceof HTMLVideoElement ? element.readyState >= 2 && element.videoWidth > 0 : false)).toBe(true);
    const singleImageCard = galleryCards.filter({ hasText: 'fixture-single' });
    await expect(singleImageCard).toHaveCount(1);
    await expect(singleImageCard.locator('.sources-add-modal__preview')).toHaveAttribute('data-preview-kind', 'image');
    const videoCard = galleryCards.filter({ hasText: 'fixture-video' });
    const videoPreview = videoCard.locator('.sources-add-modal__preview');
    await expect(videoCard).toHaveCount(1);
    await videoCard.scrollIntoViewIfNeeded();
    await expect(videoPreview).toHaveAttribute('data-preview-kind', /^(video|live-video)$/);
    const videoThumb = videoPreview.locator('img, video, canvas').first();
    await expect(videoThumb).toBeVisible();
    await expect.poll(() => videoThumb.evaluate((element) => {
      if (element instanceof HTMLImageElement) return element.complete && element.naturalWidth > 0;
      if (element instanceof HTMLVideoElement) return element.readyState >= 2 && element.videoWidth > 0;
      if (!(element instanceof HTMLCanvasElement)) return false;
      const context = element.getContext('2d');
      if (!context || element.width < 1 || element.height < 1) return false;
      try {
        const pixels = context.getImageData(0, 0, element.width, element.height).data;
        let min = 255;
        let max = 0;
        for (let index = 0; index < pixels.length; index += 64) {
          const brightness = pixels[index] + pixels[index + 1] + pixels[index + 2];
          min = Math.min(min, brightness);
          max = Math.max(max, brightness);
        }
        return max - min > 24;
      } catch { return false; }
    }), { timeout: 10000 }).toBe(true);
    const deckCard = galleryCards.filter({ hasText: 'fixture-presentation' });
    await expect(deckCard).toHaveCount(1);
    await deckCard.scrollIntoViewIfNeeded();
    const deckPreview = deckCard.locator('.sources-add-modal__preview');
    await expect(deckPreview).toHaveAttribute('data-preview-kind', 'image');
    const deckThumb = deckPreview.locator('img, video, canvas').first();
    await expect(deckThumb).toBeVisible();
    await expect.poll(() => deckThumb.evaluate((element) => element instanceof HTMLImageElement ? element.complete && element.naturalWidth > 0 : element instanceof HTMLCanvasElement ? element.width > 0 && element.height > 0 : false)).toBe(true);
    const audioCard = galleryCards.filter({ hasText: 'fixture-silent' });
    await expect(audioCard).toHaveCount(1);
    await audioCard.scrollIntoViewIfNeeded();
    const audioPreview = audioCard.locator('.sources-add-modal__preview');
    await expect(audioPreview).toHaveAttribute('data-preview-kind', 'audio');
    await expect(audioPreview.locator('svg')).toBeVisible();
    const focusedCard = videoCard;
    await focusedCard.focus();
    await expect(focusedCard).toBeFocused();
    screenshots.push(await screenshot(page, 'existing-source-gallery.png'));
    await closeDialog(page, 'Add Source');
    checks.push('Existing-source gallery cards are keyboard-focusable and show image, video, PDF slide, and audio representations');

    // Move the original video placement away from its default before reusing it.
    const videoProperties = await openProperties(page, videoOriginal.name);
    await setPositionX(videoProperties, 123);
    const videoEditedProject = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene A')?.sources.find((source) => source.id === videoOriginal.id)?.transform.x === 123, 'video placement edit reaches the saved project');
    const videoEdited = videoEditedProject.scenes.find((scene) => scene.name === 'Scene A').sources.find((source) => source.id === videoOriginal.id);
    await closeDialog(page, 'Source Properties');

    // Fade brings A's dropped and reused sources to Program, leaving B as the Preview target.
    await page.getByRole('combobox', { name: 'Scene transition', exact: true }).click();
    await page.getByRole('option', { name: 'Fade', exact: true }).click();
    await page.getByRole('button', { name: 'Transition scene', exact: true }).click();
    await expect(page.locator('.program-panel .stage-label b')).toHaveText('Scene A');
    await expect(page.locator('.stage-panel:not(.program-panel) .stage-label b')).toHaveText('Scene B');
    screenshots.push(await screenshot(page, 'studio-fade-swap.png'));
    checks.push('Studio Fade promotes the selected Preview scene and swaps the former Program scene into Preview');

    // Reuse the video in B: the asset is shared but source identity and placement are new.
    await selectSourceToReuse(page, 'fixture-video', 'Media Source · Scene A');
    project = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene B')?.sources.some((source) => source.kind === 'media' && source.mediaKind === 'video' && source.name === videoOriginal.name) === true, 'video occurrence is reused into Scene B');
    const videoClone = project.scenes.find((scene) => scene.name === 'Scene B').sources.find((source) => source.kind === 'media' && source.mediaKind === 'video');
    assert.notEqual(videoClone.id, videoOriginal.id, 'Reused media gets an independent source identity');
    assert.equal(videoClone.assetId, videoOriginal.assetId, 'Reused media shares the same imported asset');
    assert.equal(videoClone.transform.x, 0, 'Reused media starts at a fresh default placement');
    assert.equal(videoEdited.transform.x, 123, 'The original placement remains independent');
    checks.push('Reused video has a distinct source ID and fresh placement while sharing the imported asset ID');

    await selectSourceToReuse(page, 'fixture-silent', 'Audio File · Scene A', { activation: 'enter' });
    project = await waitForProject(page, (value) => value.scenes.find((scene) => scene.name === 'Scene B')?.sources.some((source) => source.kind === 'media' && source.mediaKind === 'audio' && source.name === audioSource.name) === true, 'audio occurrence is reused into Scene B');
    const audioClone = project.scenes.find((scene) => scene.name === 'Scene B').sources.find((source) => source.kind === 'media' && source.mediaKind === 'audio');
    assert.notEqual(audioClone.id, audioSource.id, 'Reused audio gets an independent source identity');
    assert.equal(audioClone.assetId, audioSource.assetId, 'Reused audio shares the same imported asset');
    checks.push('Reused audio creates an independent source occurrence while sharing the imported asset');

    // The unified Stage source toolbar exposes distinct Program and silent Preview transports.
    await expect(page.getByTestId('stage-source-controls')).toBeVisible();
    const stageSelector = page.getByRole('combobox', { name: 'Stage source', exact: true });
    const stageTransport = page.getByTestId('stage-source-transport');
    const mediaState = async () => page.evaluate(() => {
      let nextNodeId = Number(window.__studioSourcesMediaNodeSequence ?? 0);
      const nodes = Array.from(document.querySelectorAll([
        'video[data-stage-runtime-source]', 'audio[data-stage-runtime-source]',
        'video[data-stage-preview-runtime-source]', 'audio[data-stage-preview-runtime-source]',
      ].join(',')));
      const state = nodes.map((element) => {
        if (!element.dataset.studioSourcesMediaNode) {
          nextNodeId += 1;
          element.dataset.studioSourcesMediaNode = `media-node-${nextNodeId}`;
        }
        return {
        runtimeId: element.dataset.stageRuntimeSource ?? element.dataset.stagePreviewRuntimeSource,
        sourceId: element.dataset.stageSource ?? null,
        kind: element.dataset.stagePreviewRuntimeSource ? 'preview' : 'program',
        nodeId: element.dataset.studioSourcesMediaNode,
        tag: element.tagName.toLowerCase(),
        paused: element.paused,
        muted: element.muted,
        volume: element.volume,
        currentTime: element.currentTime,
        duration: element.duration,
        };
      });
      window.__studioSourcesMediaNodeSequence = nextNodeId;
      return state;
    });

    await stageSelector.click();
    await page.getByRole('option', { name: `${videoOriginal.name}, Video, Preview`, exact: true }).click();
    await expect(page.getByRole('group', { name: 'Silent Preview video playback', exact: true })).toBeVisible();
    await stageTransport.getByRole('button', { name: 'Play Preview', exact: true }).click();
    await expect(stageTransport.getByRole('button', { name: 'Pause Preview', exact: true })).toBeVisible({ timeout: 10000 });
    await expect.poll(async () => (await mediaState()).some((entry) => entry.kind === 'preview' && entry.tag === 'video' && !entry.paused && entry.muted && entry.volume === 0), { timeout: 10000 }).toBe(true);
    let players = await mediaState();
    const videoAudition = players.find((entry) => entry.kind === 'preview' && entry.tag === 'video');
    assert.ok(videoAudition, 'Preview video selection creates an isolated decoder');
    assert.equal(videoAudition.muted, true, 'Preview video is muted');
    assert.equal(videoAudition.volume, 0, 'Preview video output volume is zero');
    const videoProgram = players.find((entry) => entry.kind === 'program' && entry.tag === 'video' && entry.sourceId === videoOriginal.id);
    assert.ok(videoProgram && !videoProgram.paused, 'The shared Program video remains live while Preview is auditioned');
    assert.notEqual(videoProgram.nodeId, videoAudition.nodeId, 'Preview video has a separate media element from Program');
    const videoPreviewNode = page.locator('video[data-stage-preview-runtime-source]');
    await videoPreviewNode.evaluate((element) => { element.currentTime = Math.max(0, element.duration - 0.15); });
    const replayPreview = stageTransport.getByRole('button', { name: 'Replay Preview', exact: true });
    await expect(replayPreview).toBeVisible({ timeout: 10000 });
    screenshots.push(await screenshot(page, 'silent-preview-video-controls.png'));
    await replayPreview.click();
    await expect.poll(async () => (await mediaState()).find((entry) => entry.kind === 'preview' && entry.tag === 'video')?.currentTime ?? 0, { timeout: 5000 }).toBeGreaterThan(0.1);
    players = await mediaState();
    const replayedVideoPreview = players.find((entry) => entry.kind === 'preview' && entry.tag === 'video');
    assert.equal(replayedVideoPreview?.muted, true, 'Preview video replay remains silent');

    await stageSelector.click();
    await page.getByRole('option', { name: `${audioSource.name}, Audio, Preview`, exact: true }).click();
    await expect(page.getByRole('group', { name: 'Silent Preview audio playback', exact: true })).toBeVisible();
    const previewAudioPlayhead = stageTransport.getByRole('slider', { name: 'Preview audio position', exact: true });
    await expect(previewAudioPlayhead).toBeVisible();
    const liveAudioBefore = (await mediaState()).find((entry) => entry.kind === 'program' && entry.tag === 'audio' && entry.sourceId === audioSource.id);
    assert.ok(liveAudioBefore && !liveAudioBefore.paused, 'The Program audio fixture is playing before Preview audition');
    await stageTransport.getByRole('button', { name: 'Play Preview', exact: true }).click();
    await expect(stageTransport.getByRole('button', { name: 'Pause Preview', exact: true })).toBeVisible({ timeout: 10000 });
    await expect.poll(async () => (await mediaState()).some((entry) => entry.kind === 'preview' && entry.tag === 'audio' && !entry.paused && entry.muted && entry.volume === 0), { timeout: 10000 }).toBe(true);
    const audioAudition = (await mediaState()).find((entry) => entry.kind === 'preview' && entry.tag === 'audio');
    assert.ok(audioAudition, 'Preview audio selection creates a dedicated audio decoder');
    assert.equal(audioAudition.muted, true, 'Preview audio is muted');
    assert.equal(audioAudition.volume, 0, 'Preview audio output volume is zero');
    assert.notEqual(audioAudition.nodeId, liveAudioBefore.nodeId, 'Preview audio uses a different media element from Program');
    await expect.poll(async () => {
      const state = await mediaState();
      const live = state.find((entry) => entry.kind === 'program' && entry.tag === 'audio' && entry.sourceId === audioSource.id);
      const preview = state.find((entry) => entry.kind === 'preview' && entry.tag === 'audio' && entry.sourceId === audioSource.id);
      return live && preview && !live.paused && preview.currentTime > 0.1 && live.currentTime > liveAudioBefore.currentTime;
    }, { timeout: 10000 }).toBe(true);
    screenshots.push(await screenshot(page, 'silent-preview-audio-controls.png'));
    checks.push('Unified Stage source scope auditions Preview video and audio through separate muted decoders; the Program audio playhead continues independently');

    await stageSelector.click();
    await page.getByRole('option', { name: `${videoOriginal.name}, Video, Program`, exact: true }).click();
    const programVideo = page.locator(`video[data-stage-source="${videoOriginal.id}"][data-stage-runtime-source]`);
    await expect(programVideo).toHaveCount(1);
    const programRuntimeId = await programVideo.getAttribute('data-stage-runtime-source');
    const matchingProgramVideo = programVideo;
    const programTime = stageTransport.getByTestId('stage-media-time');
    await expect(programTime).toBeVisible();
    await expect(programTime).toHaveAttribute('aria-label', /^Program video \d+:\d{2} of \d+:\d{2}$/);
    await matchingProgramVideo.evaluate((element) => { element.currentTime = Math.max(0, element.duration - 0.15); });
    const replayMedia = stageTransport.getByRole('button', { name: 'Replay media', exact: true });
    await expect(replayMedia).toBeVisible({ timeout: 10000 });
    await replayMedia.click();
    await expect.poll(async () => (await mediaState()).find((entry) => entry.kind === 'program' && entry.tag === 'video' && entry.runtimeId === programRuntimeId)?.currentTime ?? 0, { timeout: 5000 }).toBeGreaterThan(0.1);
    checks.push('Program Replay media restarts the live video separately from Preview audition');

    await expect(page.locator('.program-panel .stage-label b')).toHaveText('Scene A');
    await expect(page.locator('.stage-panel:not(.program-panel) .stage-label b')).toHaveText('Scene B');
    screenshots.push(await screenshot(page, 'studio-scene-swap.png'));

    assert.deepEqual(rendererErrors, [], 'The renderer reported no uncaught page errors');
    console.log(JSON.stringify({ passed: true, checks, screenshots, rendererErrors }, null, 2));
  } catch (error) {
    failed = true;
    console.error(error);
    if (page) {
      const failureShot = path.join(outputRoot, 'failure.png');
      await fs.mkdir(outputRoot, { recursive: true });
      await page.screenshot({ path: failureShot }).catch(() => undefined);
      console.error(JSON.stringify({
        checks,
        screenshots,
        failureScreenshot: failureShot,
        rendererErrors,
        body: await page.locator('body').innerText().catch(() => ''),
        tempRunRoot: runRoot,
      }, null, 2));
    }
    throw error;
  } finally {
    for (const session of cdpSessions) await session.detach().catch(() => undefined);
    await closeElectron(app, page);
    if (!failed) await fs.rm(runRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

await main();
