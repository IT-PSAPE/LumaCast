import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';

// The workbench window loads long before Stream is first opened. Imported media must still reach that page: Chromium
// only lets a page use the schemes that were handled when it loaded, which no unit test can show.
const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.resolve('apps/cast/package.json'));
const ASSET = '3f6c1c52-6a0e-4d0b-9a51-0d6f5b1c2e7a.png';
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('imported Stream media loads the first time Stream opens, without a reload', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-stream-media-'));
  const media = path.join(userDataDir, 'stream', 'media');
  fs.mkdirSync(media, { recursive: true });
  fs.writeFileSync(path.join(media, ASSET), Buffer.from(PIXEL, 'base64'));
  const executablePath = process.env.ELECTRON_BINARY ?? (requireFromCast('electron') as unknown as string);
  const app = await _electron.launch({ executablePath, args: [APP_ENTRY, `--user-data-dir=${userDataDir}`] });

  try {
    const page = await app.firstWindow();
    // Stream asks the page to save before it unloads; the app may already be closing when Playwright answers.
    page.on('dialog', (dialog) => { void dialog.accept().catch(() => undefined); });
    await page.locator('[data-ui-region="app-toolbar"]').waitFor({ state: 'visible', timeout: 30_000 });
    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Stream', exact: true }).click();
    const loads = () => page.evaluate((url) => new Promise<boolean>((resolve) => {
      const image = new Image();
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
      image.src = url;
    }), `lumastream://media/${ASSET}`);
    await expect.poll(loads).toBe(true);
  } finally {
    await app.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
