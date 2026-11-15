import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';

const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.resolve('apps/cast/package.json'));
const APP_TOOLBAR_REGION = '[data-ui-region="app-toolbar"]';
const OBJECT_LIST_REGION = '[data-ui-region="object-list-panel"]';

let userDataDir = '';

test.beforeAll(() => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-inspector-checkboxes-'));
});

test.afterAll(() => {
  if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
});

test('built Cast inspector checkboxes use their visible section title and report checked state', async () => {
  test.setTimeout(90_000);
  const executablePath = process.env.ELECTRON_BINARY ?? requireFromCast('electron') as string;
  const app = await _electron.launch({
    executablePath,
    args: [APP_ENTRY, `--user-data-dir=${userDataDir}`],
  });

  try {
    const page = await app.firstWindow();
    await page.locator(APP_TOOLBAR_REGION).waitFor({ state: 'visible', timeout: 30_000 });
    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Show', exact: true }).click();
    const resourceTabs = page.getByRole('tablist', { name: 'Resource tabs' });
    await resourceTabs.getByRole('tab', { name: 'Videos', exact: true }).click();
    const videoLoop = page.getByRole('button', { name: 'Loop video', exact: true });
    const videoLoopBefore = await videoLoop.getAttribute('aria-pressed');
    expect(videoLoopBefore).toMatch(/^(true|false)$/);
    await videoLoop.click();
    const videoLoopAfter = videoLoopBefore === 'true' ? 'false' : 'true';
    await expect(videoLoop).toHaveAttribute('aria-pressed', videoLoopAfter);
    await expect(videoLoop).toHaveAttribute('title', videoLoopAfter === 'true' ? 'Loop on — click to stop at end' : 'Loop off — click to repeat');

    await resourceTabs.getByRole('tab', { name: 'Audio', exact: true }).click();
    const audioLoop = page.getByRole('button', { name: 'Loop audio', exact: true });
    const audioLoopBefore = await audioLoop.getAttribute('aria-pressed');
    expect(audioLoopBefore).toMatch(/^(true|false)$/);
    await audioLoop.click();
    const audioLoopAfter = audioLoopBefore === 'true' ? 'false' : 'true';
    await expect(audioLoop).toHaveAttribute('aria-pressed', audioLoopAfter);
    await expect(audioLoop).toHaveAttribute('title', audioLoopAfter === 'true' ? 'Loop on — click to stop at end' : 'Loop off — click to repeat');

    await page.evaluate(async () => {
      const { itemId } = await window.castApi.createItem({
        type: 'presentation',
        title: 'Inspector checkbox labels',
        themeId: null,
      });
      const snapshot = await window.castApi.getSnapshot();
      const slide = snapshot.slides.find((entry) => entry.presentationId === itemId)!;

      await window.castApi.createElement({
        slideId: slide.id,
        type: 'shape',
        x: 100,
        y: 100,
        width: 300,
        height: 200,
        payload: {
          name: 'Shape checkbox fixture',
          fillColor: '#333333',
          borderColor: '#ffffff',
          borderWidth: 1,
          borderRadius: 0,
          fillEnabled: true,
          strokeEnabled: true,
          shadowEnabled: false,
        },
      });
      await window.castApi.createElement({
        slideId: slide.id,
        type: 'text',
        x: 450,
        y: 100,
        width: 300,
        height: 100,
        payload: {
          name: 'Text checkbox fixture',
          text: 'Fixture text',
          fontFamily: 'Arial',
          fontSize: 48,
          color: '#ffffff',
          alignment: 'left',
          autoFit: false,
          strokeEnabled: false,
          shadowEnabled: false,
        },
      });
    });

    await page.reload();
    await page.locator(APP_TOOLBAR_REGION).waitFor({ state: 'visible', timeout: 30_000 });
    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Select item' }).click();
    await page.getByRole('option', { name: 'Inspector checkbox labels', exact: true }).click();
    await page.getByRole('grid', { name: 'Current slides' }).getByText('1', { exact: true }).click();

    const objectList = page.locator(OBJECT_LIST_REGION);
    await objectList.getByText('Shape checkbox fixture', { exact: true }).click();
    const shapeFill = page.getByRole('checkbox', { name: 'Fill', exact: true });
    const shapeStroke = page.getByRole('checkbox', { name: 'Text Stroke', exact: true });
    const shapeShadow = page.getByRole('checkbox', { name: 'Text Shadow', exact: true });
    await expect(shapeFill).toHaveAttribute('aria-checked', 'true');
    await expect(shapeStroke).toHaveAttribute('aria-checked', 'true');
    await expect(shapeShadow).toHaveAttribute('aria-checked', 'false');
    const fillLabelText = await shapeFill.evaluate((checkbox) => {
      const id = checkbox.getAttribute('aria-labelledby');
      return id ? document.getElementById(id)?.textContent?.trim() : null;
    });
    expect(fillLabelText).toBe('Fill');

    await objectList.getByText('Text checkbox fixture', { exact: true }).click();
    await expect(page.getByText('This panel hit an error')).toBeHidden();
    await page.getByRole('tab', { name: 'Text', exact: true }).click();
    const autoFit = page.getByRole('checkbox', { name: 'Auto-fit', exact: true });
    const textStroke = page.getByRole('checkbox', { name: 'Text Stroke', exact: true });
    const textShadow = page.getByRole('checkbox', { name: 'Text Shadow', exact: true });
    await expect(autoFit).toHaveAttribute('aria-checked', 'false');
    await expect(textStroke).toHaveAttribute('aria-checked', 'false');
    await expect(textShadow).toHaveAttribute('aria-checked', 'false');
  } finally {
    await app.close();
  }
});
