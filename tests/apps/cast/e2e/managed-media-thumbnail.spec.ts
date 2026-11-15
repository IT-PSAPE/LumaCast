import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.join(APP_ENTRY, 'package.json'));

test('a managed image loads in the built renderer and can be added from its media picker', async () => {
  const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), 'lumacast-thumbnail-'));
  let app: ElectronApplication | undefined;
  try {
    app = await _electron.launch({
      executablePath: process.env.ELECTRON_BINARY ?? requireFromCast('electron') as string,
      args: [APP_ENTRY, `--user-data-dir=${path.join(workspace, 'profile')}`],
    });
    const page = await app.firstWindow();
    await page.locator('[data-ui-region="app-toolbar"]').waitFor();
    const fixture = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 48;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#2b81c7';
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const mediaPath = path.join(workspace, 'fixture.png');
    await writeFile(mediaPath, Buffer.from(fixture, 'base64'));
    await page.evaluate(async (src) => {
      await window.castApi.createItem({ type: 'presentation', title: 'Thumbnail test deck', themeId: null });
      await window.castApi.createMediaAsset({ type: 'image', name: 'Thumbnail test image', src });
    }, mediaPath);

    await page.reload();
    await page.getByRole('tab', { name: 'Images', exact: true }).click();
    const binImage = page.getByRole('img', { name: 'Thumbnail test image', exact: true });
    await expect(binImage).toBeVisible();
    await expect(binImage).toHaveAttribute('src', /^cast-media:/);
    await expect.poll(() => binImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(binImage).toHaveCSS('object-fit', 'contain');
    const unknownMediaStatus = await page.evaluate(async () => {
      const response = await fetch('cast-media://m00000000000000000000000000000000');
      return response.status;
    });
    expect(unknownMediaStatus).toBe(403);
    await page.screenshot({ path: test.info().outputPath('media-bin.png') });

    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Select item' }).click();
    await page.getByRole('option', { name: 'Thumbnail test deck', exact: true }).click();
    await page.getByRole('grid', { name: 'Current slides' }).getByText('1', { exact: true }).click();
    await page.getByRole('button', { name: 'Add image', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Add Image Element', exact: true });
    const pickerImage = picker.getByRole('img', { name: 'Thumbnail test image', exact: true });
    await expect(pickerImage).toBeVisible();
    await expect.poll(() => pickerImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(pickerImage).toHaveCSS('object-fit', 'cover');
    await picker.getByRole('button', { name: 'Thumbnail test image', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('media-picker.png') });
    await picker.getByRole('button', { name: 'Add (1)', exact: true }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.locator('[data-ui-region="object-list-panel"]').getByText('Image', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => page.evaluate(async () => {
      const { mediaAssets, slideElements } = await window.castApi.getSnapshot();
      const asset = mediaAssets.find((entry) => entry.name === 'Thumbnail test image');
      return asset !== undefined && slideElements.some((entry) => entry.type === 'image' && 'src' in entry.payload && entry.payload.src === asset.src);
    })).toBe(true);
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});
