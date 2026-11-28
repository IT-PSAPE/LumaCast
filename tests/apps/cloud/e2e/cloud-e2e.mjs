// LumaCloud headless smoke (`npm run e2e:ci` in apps/cloud). Launches the built
// renderer in real Electron on the deterministic catalog fixture, browses the
// catalog, selects cards, drives the offline state and proves that nothing was
// installed. It never touches the network, the OS app folders or a real
// profile. On Linux CI, run under a virtual display (xvfb-run).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { resolveAppElectron } from '../../../../tool/app-electron.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const renderer = path.join(root, 'apps/cloud/out/renderer/index.html');

async function run() {
  assert.ok(existsSync(renderer), 'apps/cloud/out/renderer/index.html is missing; run "npm run build:cloud" first');
  const profile = await mkdtemp(path.join(tmpdir(), 'cloud-e2e-'));
  let app;
  try {
    const env = { ...process.env, CLOUD_E2E_DATA: profile, CLOUD_E2E_RENDERER: renderer };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    const runtime = resolveAppElectron('cloud');
    app = await _electron.launch({ executablePath: runtime.binaryPath, args: [path.join(here, 'cloud-e2e.fixture.cjs')], env });
    const page = await app.firstWindow();
    const problems = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });

    // Browse the catalog fixture.
    await page.getByRole('heading', { name: 'Apps' }).waitFor({ timeout: 60_000 });
    const iconSources = new Set();
    for (const name of ['LumaCast', 'Lumaflux', 'LumaStream', 'LumaCloud']) {
      const heading = page.getByRole('heading', { name, exact: true });
      const icon = heading.locator('img[alt=""]');
      assert.equal(await icon.isVisible(), true, `${name} must display its app icon by its name`);
      const { src, width, height } = await icon.evaluate(async (image) => {
        await image.decode();
        const { width, height } = image.getBoundingClientRect();
        return { src: image.currentSrc, width, height };
      });
      assert.deepEqual([width, height], [24, 24], `${name} app icon must fit the shared icon slot`);
      iconSources.add(src);
    }
    assert.equal(iconSources.size, 4, 'each branded card must have its own icon');
    for (const name of ['LumaChord', 'LumaSoundboard']) {
      const heading = page.getByRole('heading', { name, exact: true });
      assert.equal(await heading.locator('img').count(), 0, `${name} has no custom app icon`);
      const placeholder = heading.locator('[data-app-icon="placeholder"]');
      assert.equal(await placeholder.isVisible(), true, `${name} must display a placeholder icon`);
      assert.equal(await placeholder.getAttribute('aria-hidden'), 'true');
      const { width, height } = await placeholder.boundingBox();
      assert.deepEqual([width, height], [24, 24], `${name} placeholder must fit the shared icon slot`);
    }

    const castCard = page.getByRole('group', { name: 'LumaCast' });
    const fluxCard = page.getByRole('group', { name: 'Lumaflux' });
    await fluxCard.getByRole('button', { name: 'Install' }).waitFor();
    const chordCard = page.getByRole('group', { name: 'LumaChord' });
    await chordCard.getByText('Not released for macOS yet.').waitFor();
    assert.equal(await chordCard.getByRole('button', { name: 'Not available' }).isDisabled(), true, 'an unreleased app must not be installable');
    await page.getByRole('button', { name: 'More actions for LumaCast' }).waitFor();

    // Select cards; the bar appears after the grid and does not move any card.
    const before = await castCard.boundingBox();
    await castCard.getByRole('button', { name: 'Select LumaCast' }).click();
    await page.getByText('1 selected').waitFor();
    await chordCard.getByRole('button', { name: 'Select LumaChord' }).click();
    await page.getByText('2 selected').waitFor();
    const after = await castCard.boundingBox();
    assert.deepEqual(after, before, 'selecting cards moved the grid');
    await page.getByRole('button', { name: 'Clear' }).click();
    await page.getByText('2 selected').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => globalThis.document.activeElement?.getAttribute('aria-label')), 'LumaCast', 'focus should return to the first selected card after Clear');

    // Offline: banner shown, Update disabled with its reason; back online restores it.
    await page.evaluate(() => globalThis.dispatchEvent(new Event('offline')));
    await page.getByText("You're offline").waitFor();
    const update = castCard.getByRole('button', { name: 'Update' });
    assert.equal(await update.isDisabled(), true, 'Update must be disabled offline');
    await castCard.getByText('Offline. Reconnect to install or update.').waitFor();
    await page.evaluate(() => globalThis.dispatchEvent(new Event('online')));
    await page.getByText("You're offline").waitFor({ state: 'detached' });
    assert.equal(await update.isDisabled(), false, 'Update must be enabled again online');

    // No install happened: the Activity list is empty.
    await page.getByRole('button', { name: 'Activity' }).click();
    assert.equal(await page.getByText(/Downloading|Installing|Verifying/).count(), 0, 'no operation may have started');

    assert.deepEqual(problems, [], 'the page logged errors');
    console.log(JSON.stringify({ ok: true, electron: runtime.version }));
  } finally {
    try { await app?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
