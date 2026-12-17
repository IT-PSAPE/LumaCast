import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect } from '@playwright/test';
import sharp from 'sharp';
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const profile = await mkdtemp(path.join(tmpdir(), 'recast-e2e-'));
const destination = path.join(profile, 'exports');
const nextDestination = path.join(profile, 'next-exports');
const png = path.join(profile, 'Recast artwork.png');
const second = path.join(profile, 'Flux artwork.png');
const pdf = path.join(profile, 'Project brief.pdf');
const csv = path.join(profile, 'Inventory.csv');
const unsupported = path.join(profile, 'Project notes.md');
const audio = path.join(profile, 'Sound check.wav');
const invalidData = path.join(profile, 'Catalog.json');
const longImage = path.join(profile, `Production still ${'0123456789abcdef'.repeat(10)}.png`);
const screenshots = process.env.RECAST_SMOKE_SCREENSHOTS;

function tone() {
  const rate = 22050;
  const seconds = 8;
  const bytes = rate * seconds * 2;
  const data = Buffer.alloc(44 + bytes);
  data.write('RIFF', 0);
  data.writeUInt32LE(bytes + 36, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(bytes, 40);
  for (let frame = 0; frame < rate * seconds; frame++) {
    data.writeInt16LE(Math.round(Math.sin(frame * 2 * Math.PI * 440 / rate) * 1500), 44 + frame * 2);
  }
  return data;
}

async function showFiles(page, paths) {
  const devtools = await page.context().newCDPSession(page);
  try {
    const zone = await page.getByRole('region', { name: 'Drop files here' }).boundingBox();
    assert.ok(zone, 'empty workspace must be a visible file drop target');
    const drop = {
      x: zone.x + zone.width / 2, y: zone.y + zone.height / 2,
      data: { items: [], files: paths, dragOperationsMask: 1 },
    };
    await devtools.send('Input.dispatchDragEvent', { ...drop, type: 'dragEnter' });
    await devtools.send('Input.dispatchDragEvent', { ...drop, type: 'dragOver' });
    await expect(page.getByText('Release to add files', { exact: true })).toBeVisible();
    await devtools.send('Input.dispatchDragEvent', { ...drop, type: 'drop' });
  } finally {
    await devtools.detach();
  }
}

let app;
try {
  await Promise.all([
    mkdir(destination), mkdir(nextDestination),
    sharp(path.join(root, 'apps/recast/resources/icon.png')).resize(512, 512).png().toFile(png),
    sharp(path.join(root, 'apps/flux/resources/icon.png')).resize(512, 512).png().toFile(second),
    writeFile(csv, 'name,stock\nTripod,4\n'), writeFile(unsupported, 'Photography project'),
    writeFile(audio, tone()), writeFile(invalidData, '{'),
  ]);
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const original = await readFile(png);
  const packaged = process.env.RECAST_SMOKE_EXECUTABLE;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  app = await _electron.launch({
    executablePath: packaged || resolveAppElectron('recast').binaryPath,
    args: [...(packaged ? [] : [path.join(root, 'apps/recast')]), `--user-data-dir=${path.join(profile, 'app-data')}`],
    env,
  });
  const page = await app.firstWindow();
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const checkbox = (name) => page.getByRole('checkbox', { name, exact: true });
  const row = (file) => button(`Settings for ${path.basename(file)}`);
  const inlineFormat = (file) => page.getByRole('combobox', { name: `Output format for ${path.basename(file)}`, exact: true });
  const options = (file) => button(`Options for ${path.basename(file)}`);
  async function disclose(trigger, expanded = true) {
    if (await trigger.getAttribute('aria-expanded') !== String(expanded)) {
      await trigger.focus();
      await page.keyboard.press('Enter');
    }
    await expect(trigger).toHaveAttribute('aria-expanded', String(expanded));
  }
  const workspaceQueue = button(/^Files in this workspace/);
  const showQueue = () => disclose(workspaceQueue);
  async function fileAction(name) {
    await button('File actions').click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  }
  async function chooseEmptyTool(name) {
    const chooser = button(/choose tool/i);
    await chooser.click();
    await page.getByRole('menuitem', { name, exact: true }).click();
    await expect(chooser).toHaveAccessibleName(`${name}, choose tool`);
  }
  const include = (file) => checkbox(`Include ${path.basename(file)}`);
  const folder = (name) => button(`Choose output folder, current folder ${name}`);
  const notice = (message) => page.getByRole('status').filter({ hasText: message });
  const capture = async (name) => {
    if (screenshots) await page.screenshot({ path: path.join(screenshots, `recast-${name}.png`), animations: 'disabled' });
  };
  const clear = async () => {
    await fileAction('Clear queue');
    const confirmation = page.getByRole('alertdialog');
    await expect.poll(async () => await confirmation.isVisible() || await button('Add files').evaluate((element) => element === document.activeElement)).toBe(true);
    if (await confirmation.isVisible()) await confirmation.getByRole('button', { name: /^Remove files?$/ }).click();
    await expect(button('Add files')).toBeFocused();
  };
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

  const pdfBytes = await app.evaluate(async ({ BrowserWindow, dialog, shell }, paths) => {
    const fixture = new BrowserWindow({ show: false });
    let bytes;
    try {
      await fixture.loadURL('data:text/html,' + encodeURIComponent('<h1>Project brief</h1><p>Photography inventory</p><h1 style="break-before:page">Schedule</h1>'));
      bytes = await fixture.webContents.printToPDF({});
    } finally { fixture.destroy(); }
    let pick = 0;
    dialog.showOpenDialog = async (_window, options) => {
      if (options.properties.includes('openDirectory')) return { canceled: false, filePaths: [paths.folders[pick++]] };
      globalThis.recastSmokeFilters = options.filters;
      return { canceled: false, filePaths: globalThis.recastSmokeInputs ?? paths.inputs };
    };
    shell.showItemInFolder = (selectedPath) => { globalThis.recastSmokeRevealed = selectedPath; };
    return Array.from(bytes);
  }, { folders: [path.parse(destination).root, destination, nextDestination, destination], inputs: [png, second, csv, pdf, unsupported] });
  await writeFile(pdf, Buffer.from(pdfBytes));
  const { tools } = await page.evaluate(() => window.recast.configuration());

  await expect(page.getByRole('heading', { name: 'All files', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'File tools' })).toHaveCount(0);
  await expect(button('Add files')).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'Output format' })).toHaveCount(0);
  await expect(page.getByRole('contentinfo', { name: 'Export' })).toHaveCount(0);
  await capture('workspace');
  await button('Supported formats').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'PDF documents' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Format availability' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button('Supported formats')).toBeFocused();

  await button('Add files').click();
  await expect(inlineFormat(png)).toBeVisible();
  await expect(inlineFormat(pdf).locator('xpath=ancestor::li')).toContainText('2 PNGs');
  await expect(include(unsupported)).toBeDisabled();
  await folder('Downloads').click();
  await expect(folder(path.parse(destination).root)).toHaveText(path.parse(destination).root);
  await folder(path.parse(destination).root).click();
  await expect(folder('exports')).toBeVisible();
  const outputFormat = page.getByRole('combobox', { name: 'Output format' });
  await inlineFormat(png).focus();
  await page.keyboard.press('Space');
  await page.getByRole('option', { name: 'WebP', exact: true }).click();
  const quality = page.getByRole('slider', { name: 'Quality' });
  await expect(quality).toHaveCount(0);
  await disclose(options(png));
  await quality.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(quality).toHaveAttribute('aria-valuetext', '84%');
  await capture('convert-options');
  await button(/Apply.*1 other/i).click();
  await expect(notice(/Applied output settings/i)).toBeVisible();
  await expect(inlineFormat(second)).toContainText('WebP');
  await disclose(options(second));
  await expect(quality).toHaveAttribute('aria-valuetext', '84%');
  await disclose(options(second), false);
  await expect(quality).toHaveCount(0);
  await include(second).uncheck();
  await expect(button('Convert 3 files')).toBeEnabled();
  await disclose(options(pdf));
  const firstPage = page.getByLabel('First page', { exact: true });
  await firstPage.fill('3');
  await expect(notice(/Applied output settings/i)).toHaveCount(0);
  await expect(firstPage).toHaveAttribute('aria-invalid', 'true');
  await disclose(options(png));
  await expect(firstPage).toHaveCount(0);
  await expect(button('Convert 3 files')).toBeDisabled();
  await button('Review settings').click();
  await expect(firstPage).toBeFocused();
  await capture('validation');
  await firstPage.fill('1');
  await disclose(options(pdf), false);
  await disclose(options(png));
  await disclose(options(png), false);
  await capture('batch');
  await button('Convert 3 files').click();
  await expect(notice('4 files saved.')).toBeVisible();
  assert.equal((await sharp(path.join(destination, 'Recast artwork.webp')).metadata()).format, 'webp');
  assert.equal((await sharp(path.join(destination, 'Project brief-page-2.png')).metadata()).format, 'png');
  assert.deepEqual(JSON.parse(await readFile(path.join(destination, 'Inventory.json'), 'utf8')), [{ name: 'Tripod', stock: '4' }]);
  assert.ok(!(await readdir(destination)).includes('Flux artwork.webp'));
  await folder('exports').click();
  await expect(folder('next-exports')).toBeVisible();
  await button('Show in folder').click();
  await expect.poll(() => app.evaluate(() => globalThis.recastSmokeRevealed)).toBe(path.join(destination, 'Recast artwork.webp'));
  await folder('next-exports').click();
  await include(second).check();
  await expect(button('Convert 1 file')).toBeEnabled();
  await button('Convert 1 file').click();
  await expect(notice('1 file saved.')).toBeVisible();
  assert.equal((await sharp(path.join(destination, 'Flux artwork.webp')).metadata()).format, 'webp');

  await button('Edit').click();
  await expect(button('Save edits')).toBeDisabled();
  const source = page.getByRole('img', { name: 'Source file preview' });
  await expect(source).toBeVisible();
  const imageBounds = await source.boundingBox();
  assert.ok(imageBounds.height > 160, 'edit preview should be larger than the former inspector thumbnail');
  const x = imageBounds.x + imageBounds.width / 4;
  const y = imageBounds.y + imageBounds.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + imageBounds.width / 2, y + imageBounds.height / 2, { steps: 6 });
  await page.mouse.up();
  const cropDetails = button(/^Crop coordinates/);
  await expect(page.getByLabel('Left (px)')).toHaveCount(0);
  await disclose(cropDetails);
  await page.getByLabel('Width (px)', { exact: true }).fill('320');
  await page.getByLabel('Height (px)', { exact: true }).fill('256');
  await page.getByLabel('Left (px)').fill('500');
  await expect(page.getByLabel('Left (px)')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(/edits? ready/)).toHaveCount(0);
  await expect(page.getByLabel('Left (px)')).toHaveAccessibleDescription('Keep the crop inside the image.');
  await showQueue();
  await row(second).click();
  await expect(button('Save 1 edit')).toBeDisabled();
  await button('Review settings').click();
  await expect(page.getByLabel('Left (px)')).toBeFocused();
  await page.getByLabel('Left (px)').fill('80');
  await page.getByLabel('Top (px)').fill('80');
  await expect(page.getByLabel('Left (px)')).not.toHaveAttribute('aria-invalid', 'true');
  await disclose(cropDetails, false);
  await disclose(cropDetails);
  await expect(page.getByLabel('Width (px)', { exact: true })).toHaveValue('320');
  await disclose(cropDetails, false);
  await expect(page.getByLabel('Width (px)', { exact: true })).toHaveCount(0);
  await capture('crop');
  await button('Edited').click();
  await expect(page.getByRole('img', { name: 'Edited image framing' })).toBeVisible();
  await button('Save 1 edit').click();
  await expect(notice('1 file saved.')).toBeVisible();
  const cropped = await sharp(path.join(destination, 'Recast artwork-edited.png')).metadata();
  assert.deepEqual([cropped.width, cropped.height], [320, 256]);
  assert.deepEqual(await readFile(png), original);
  if (tools.ghostscript) {
    await showQueue();
    await row(pdf).click();
    await expect(page.getByRole('img', { name: 'Source PDF page 1' })).toBeVisible();
    await button('Next').click();
    await expect(page.getByRole('img', { name: 'Source PDF page 2' })).toBeVisible();
  }

  await button('Images').click();
  await button('Crop & resize').click();
  await showQueue();
  await expect(row(png)).toBeVisible();
  await expect(row(csv)).toHaveCount(0);
  await disclose(workspaceQueue, false);
  await disclose(cropDetails);
  await expect(page.getByLabel('Width (px)', { exact: true })).toHaveValue('320');
  await disclose(cropDetails, false);
  await expect(page.getByLabel('Width (px)', { exact: true })).toHaveCount(0);
  await expect(source).toBeVisible();
  await capture('images');
  await button('Edited').click();
  await expect(page.getByRole('img', { name: 'Edited image framing' })).toBeVisible();
  await capture('edited');
  await button('PDFs').click();
  await button('Extract pages').click();
  await showQueue();
  await expect(row(pdf)).toBeVisible();
  await expect(row(png)).toHaveCount(0);
  await button('Data').click();
  await expect(button('Convert')).toBeVisible();
  await expect(button('Compress')).toHaveCount(0);
  await expect(button('Edit')).toHaveCount(0);
  await button('Other files').click();
  await expect(button('Create ZIP')).toBeVisible();
  await expect(button('Convert')).toHaveCount(0);
  await button('Images').click();
  await button('Archive').click();
  await button('Create ZIP').click();
  await expect(notice('1 file saved.')).toBeVisible();
  const imageZip = await readFile(path.join(destination, 'Recast archive.zip'));
  assert.ok(imageZip.includes('Recast artwork.png') && imageZip.includes('Flux artwork.png'));
  assert.ok(!imageZip.includes('Inventory.csv') && !imageZip.includes('Project notes.md'));
  await button('All files').click();
  await button('Compress').click();
  await fileAction('Exclude all eligible files');
  await include(png).check();
  await button('Compress 1 file').click();
  await expect(notice('1 file saved.')).toBeVisible();
  assert.equal((await sharp(path.join(destination, 'Recast artwork-compressed.webp')).metadata()).format, 'webp');

  await button('Remove Project brief.pdf').click();
  await button('Archive').click();
  await fileAction('Include all eligible files');
  await button('Create ZIP').click();
  await expect(notice('1 file saved.')).toBeVisible();
  const zip = await readFile(path.join(destination, 'Recast archive (2).zip'));
  assert.ok(zip.includes('Project notes.md') && zip.includes('Recast artwork.png'));
  await include(unsupported).uncheck();
  await expect(button('Create ZIP')).toBeEnabled();
  await button('Create ZIP').click();
  await expect(button('Create another ZIP')).toBeEnabled();
  const newZip = await readFile(path.join(destination, 'Recast archive (3).zip'));
  assert.ok(!newZip.includes('Project notes.md') && newZip.includes('Recast artwork.png'));

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(680, 620));
  await expect(button('Create another ZIP')).toBeInViewport();
  const layout = await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]);
  assert.equal(layout[0], layout[1], 'narrow populated window has horizontal overflow');
  await capture('compact-populated');
  await clear();
  await capture('compact');
  const workspace = page.getByRole('combobox', { name: 'Workspace' });
  await workspace.click();
  await page.getByRole('option', { name: /^Images(?: \(\d+\))?$/ }).click();
  await app.evaluate((_electron, paths) => { globalThis.recastSmokeInputs = paths; }, [png, csv]);
  await button('Add files').click();
  const pickerFilters = await app.evaluate(() => globalThis.recastSmokeFilters);
  assert.ok(pickerFilters[0].extensions.includes('png') && pickerFilters[0].extensions.includes('jpg'));
  assert.ok(pickerFilters.some(({ extensions }) => extensions.includes('*')));
  await expect(workspace).toContainText('Images');
  await expect(page.getByRole('list', { name: 'Queued files' }).getByRole('listitem')).toHaveCount(1);
  await button('View all files').click();
  await expect(workspace).toContainText('All files');
  await expect(page.getByRole('list', { name: 'Queued files' }).getByRole('listitem')).toHaveCount(2);
  await workspace.click();
  await page.getByRole('option', { name: /^Images(?: \(\d+\))?$/ }).click();
  await button('Crop & resize').click();
  await disclose(button(/^Resize and rotate/));
  await page.getByLabel('Resize width (px)').fill('96');
  await showQueue();
  await button('Remove Recast artwork.png').click();
  const removal = page.getByRole('alertdialog');
  await expect(removal).toContainText('unsaved settings');
  await removal.getByRole('button', { name: 'Keep files' }).click();
  await expect(page.getByLabel('Resize width (px)')).toHaveValue('96');
  await workspace.click();
  await page.getByRole('option', { name: /^All files(?: \(\d+\))?$/ }).click();
  await clear();
  await chooseEmptyTool('Convert');
  await showFiles(page, [csv, invalidData]);
  await expect(inlineFormat(csv)).toBeVisible();
  await button('Convert 2 files').click();
  await expect(button('Retry 1 file')).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText(/failed/i);
  await writeFile(invalidData, '[{"product":"Lens"}]');
  await button('Retry 1 file').click();
  await expect(notice('1 file saved.')).toBeVisible();
  assert.deepEqual((await readFile(path.join(destination, 'Catalog.csv'), 'utf8')).trim().split(/\r?\n/), ['product', 'Lens']);
  assert.ok(!(await readdir(destination)).includes('Inventory (3).json'), 'retry must skip already completed files');
  await clear();

  const large = path.join(profile, 'Camera capture.raw');
  await writeFile(large, randomBytes(24 * 1024 * 1024));
  await chooseEmptyTool('Archive');
  await showFiles(page, [large, unsupported]);
  await outputFormat.click();
  await page.getByRole('option', { name: 'GZIP', exact: true }).click();
  await button('Create 2 GZIPs').click();
  await expect(page.getByRole('status').filter({ hasText: 'Exporting 1 of 2' })).toContainText('Camera capture.raw');
  await button('Cancel export').click();
  await expect(notice('Export stopped.')).toBeVisible();
  const cancelledOutputs = await readdir(destination);
  assert.ok(!cancelledOutputs.some((file) => file.endsWith('.gz') || file.startsWith('.recast-')), 'cancelled and queued exports must leave no partial output');
  await include(large).uncheck();
  await button('Create 1 GZIP').click();
  await expect(notice('1 file saved.')).toBeVisible();
  assert.ok((await readdir(destination)).some((file) => file.endsWith('.gz')));
  await clear();

  await copyFile(png, longImage);
  await chooseEmptyTool('Convert');
  await showFiles(page, [longImage]);
  const longFormat = inlineFormat(longImage);
  const longOptions = options(longImage);
  await expect(longFormat).toBeVisible();
  for (const zoom of [1, 1.5]) {
    await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(Math.ceil(680 / zoom));
    for (const control of [longFormat, longOptions]) {
      const fits = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.left < -1 || rect.right > window.innerWidth + 1) return false;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (getComputedStyle(parent).overflowX === 'visible') continue;
          const bounds = parent.getBoundingClientRect();
          if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1) return false;
        }
        return true;
      });
      assert.ok(fits, `long filename pushes a row control beyond the available width at ${zoom * 100}% zoom`);
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport({ ratio: 0.99 });
      const visible = await control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        for (const x of [box.left + 2, box.right - 2]) {
          if (!element.contains(document.elementFromPoint(x, box.top + box.height / 2))) return false;
        }
        return true;
      });
      assert.ok(visible, `long filename clips ${await control.getAttribute('aria-label') ?? 'row control'} at ${zoom * 100}% zoom`);
    }
    await disclose(longOptions);
    await expect(quality).toBeVisible();
    await disclose(longOptions, false);
    if (zoom === 1.5 && screenshots) {
      const nativePng = await app.evaluate(async ({ BrowserWindow }) =>
        Array.from((await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG()));
      await writeFile(path.join(screenshots, 'recast-compact-zoom.png'), Buffer.from(nativePng));
    }
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await button(`Remove ${path.basename(longImage)}`).click();
  await expect(button('Add files')).toBeFocused();

  if (tools.media) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
    await button('Audio').click();
    await chooseEmptyTool('Compress');
    await chooseEmptyTool('Trim');
    await showFiles(page, [audio]);
    const player = page.getByLabel('Source audio preview', { exact: true });
    await expect(button('Set start here')).toBeEnabled();
    async function seek(seconds) {
      await player.evaluate((element, time) => new Promise((resolve) => {
        element.addEventListener('seeked', () => resolve(), { once: true });
        element.currentTime = time;
      }), seconds);
    }
    await seek(1.25);
    await button('Set start here').click();
    const exactTimes = button(/^Exact trim times/);
    await expect(page.getByLabel('Start time (s)')).toHaveCount(0);
    await disclose(exactTimes);
    await expect(page.getByLabel('Start time (s)')).toHaveValue('1.25');
    await seek(3.75);
    await button('Set end here').click();
    await expect(page.getByLabel('End time (s)')).toHaveValue('3.75');
    await expect(page.getByRole('slider', { name: 'Trim start', exact: true })).toBeVisible();
    await disclose(exactTimes, false);
    await expect(page.getByLabel('Start time (s)')).toHaveCount(0);
    await capture('trim');
    await button('Play selection').click();
    await expect(button('Pause selection')).toBeVisible();
    await expect.poll(() => player.evaluate((element) => ({
      stopped: element.paused,
      position: Math.round(element.currentTime * 100) / 100,
      error: element.error?.message ?? null,
    })), { timeout: 12000 }).toEqual({ stopped: true, position: 3.75, error: null });
    await button('Save 1 edit').click();
    await expect(notice('1 file saved.')).toBeVisible();
    const wav = await readFile(path.join(destination, 'Sound check-edited.wav'));
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    const rate = wav.readUInt32LE(wav.indexOf('fmt ') + 16);
    const dataSize = wav.readUInt32LE(wav.indexOf('data') + 4);
    assert.ok(Math.abs(dataSize / rate - 2.5) < 0.01, 'trimmed WAV should contain the selected 2.5 seconds');

    await button('Compress').click();
    await disclose(button(/^Output format/));
    await expect(outputFormat).toContainText('MP3');
    await outputFormat.focus();
    for (const [key, label] of [['End', 'FLAC'], ['Home', 'MP3']]) {
      await page.keyboard.press('Space');
      await expect(page.getByRole('listbox')).toBeVisible();
      await expect(page.getByRole('option', { name: label, exact: true })).toBeVisible();
      await page.keyboard.press(key);
      await expect(page.getByRole('option', { name: label, exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('listbox')).toHaveCount(0);
      await expect(outputFormat).toContainText(label);
      await expect(outputFormat).toBeFocused();
      if (label === 'FLAC') await expect(quality).toHaveCount(0);
      else await expect(quality).toBeVisible();
    }
    await button('Compress 1 file').click();
    await expect(notice('1 file saved.')).toBeVisible();
    assert.ok((await readFile(path.join(destination, 'Sound check-compressed.mp3'))).length > 0);
  }
  assert.deepEqual(errors, []);
  console.log(`Recast smoke passed. Verified file-type workspaces, filtered intake, workspace-scoped exports, draft retention, unsaved edit recovery, mixed batch conversion, compression, cancellation and recovery, per-file scope, compatible settings, inclusion, PDF rasterization, original output reveal, retry, crop, ZIP membership, native drop, keyboard focus, compact layout, and long filenames at 150% zoom. Media trim ${tools.media ? 'verified' : 'skipped (FFmpeg unavailable)'}. PDF navigation ${tools.ghostscript ? 'verified' : 'skipped (Ghostscript unavailable)'}.`);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
