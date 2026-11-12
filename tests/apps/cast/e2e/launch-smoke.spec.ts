import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';

// Launch smoke: boots the BUILT Cast app (`npm run build --workspace apps/cast`)
// in real Electron with a throwaway --user-data-dir and asserts a main window
// renders. Every spec in this folder drives Electron through `_electron.launch`,
// not plain Chromium; the `webServer` entry in playwright.config.ts is a legacy
// static server that none of them depends on.
//
// The profile is seeded with an agent credentials file holding a ciphertext the
// OS keychain could never decrypt. Credentials are decrypted lazily (first agent
// use), so launch must neither touch the keychain nor log a decrypt failure; if
// startup ever decrypts again, a macOS Keychain prompt would block the window.
const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.resolve('apps/cast/package.json'));
const WINDOW_TIMEOUT_MS = 30_000;

test('boots, renders the main window, and does not decrypt stored credentials at launch', async () => {
  test.setTimeout(90_000);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-launch-smoke-'));
  fs.writeFileSync(
    path.join(userDataDir, 'agent-credentials.json'),
    JSON.stringify({ version: 1, keys: { anthropic: Buffer.from('not-real-ciphertext').toString('base64') } }),
  );

  const executablePath = process.env.ELECTRON_BINARY ?? (requireFromCast('electron') as unknown as string);
  const app = await _electron.launch({ executablePath, args: [APP_ENTRY, `--user-data-dir=${userDataDir}`] });
  const mainLogs: string[] = [];
  app.process().stdout?.on('data', (chunk: Buffer) => mainLogs.push(String(chunk)));
  app.process().stderr?.on('data', (chunk: Buffer) => mainLogs.push(String(chunk)));

  try {
    const page = await app.firstWindow();
    await page.locator('[data-ui-region="app-toolbar"]').waitFor({ state: 'visible', timeout: WINDOW_TIMEOUT_MS });

    const windowCount = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length);
    expect(windowCount).toBeGreaterThanOrEqual(1);
    expect(await page.title()).not.toBe('');
    await expect(page.locator('#root')).not.toBeEmpty();

    // Keep the settle window short: a startup decrypt would already have logged.
    await page.waitForTimeout(500);
    expect(mainLogs.join('')).not.toContain('Failed to decrypt stored key');
  } finally {
    await app.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
