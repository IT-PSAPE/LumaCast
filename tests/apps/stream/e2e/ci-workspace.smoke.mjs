// Headless CI smoke for Stream workspace behaviour: scene switching, source add/remove,
// settings persistence across a restart, and keyboard-reachable layout controls.
// No capture hardware, no network, no audio device. Uses LUMASTREAM_DATA_DIR for isolation.
// Run through `npm run e2e:ci --workspace apps/stream` (wrap in xvfb-run on Linux CI).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closeElectron, expect, launchStream, makeRunRoot, makeTwoSceneProject, seedWorkspace, shot } from './ci-support.mjs';

async function openWindow(app, errors) {
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('.program-panel .stage-surface').waitFor({ timeout: 60000 });
  return page;
}

async function readProjectFrameRate(dataDirectory, collectionId) {
  const project = JSON.parse(await fs.readFile(path.join(dataDirectory, 'scene-collections', `${collectionId}.json`), 'utf8'));
  return project.output.frameRate;
}

async function main() {
  const runRoot = await makeRunRoot('lumastream-ci-workspace-');
  const dataDirectory = path.join(runRoot, 'data');
  const collectionId = await seedWorkspace(dataDirectory, makeTwoSceneProject());
  const rendererErrors = [];
  let failure = null;
  let app = null;
  let page;
  try {
    app = await launchStream(dataDirectory);
    page = await openWindow(app, rendererErrors);

    // The data directory override is honoured: the app keeps its profile there, not under the default location.
    await expect.poll(async () => (await fs.readdir(dataDirectory)).includes('user-data'), { timeout: 20000 }).toBe(true);

    // Scene switching: choosing a scene in the Scenes dock puts it on Program.
    const scenes = page.locator('.scenes-dock');
    await expect(page.locator('.program-panel [data-stage-scene]')).toHaveText('Scene A');
    await scenes.getByRole('button', { name: 'Scene B', exact: true }).click();
    await expect(page.locator('.program-panel [data-stage-scene]')).toHaveText('Scene B', { timeout: 15000 });
    await expect(scenes.getByRole('button', { name: 'Scene B', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('[role="treeitem"]').filter({ hasText: 'Banner' })).toBeVisible();
    await expect(page.locator('[role="treeitem"]').filter({ hasText: 'Left Panel' })).toHaveCount(0);
    await shot(page, 'workspace-scene-b');
    await page.waitForTimeout(1000); // let the 350 ms fade finish; a Program switch is ignored mid-transition
    await scenes.getByRole('button', { name: 'Scene A', exact: true }).click();
    await expect(page.locator('.program-panel [data-stage-scene]')).toHaveText('Scene A', { timeout: 15000 });

    // Source add and remove through the Sources dock.
    const sources = page.locator('.sources-dock');
    await sources.getByRole('button', { name: 'Add source' }).click();
    await page.getByRole('dialog', { name: 'Add Source' }).getByRole('button', { name: 'Color Source', exact: true }).click();
    const added = page.locator('[role="treeitem"]').filter({ hasText: /Color/ });
    await expect(added).toHaveCount(1, { timeout: 15000 });
    await added.first().click();
    await sources.getByRole('button', { name: 'More source actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete Source' }).click();
    await expect(page.locator('[role="treeitem"]').filter({ hasText: /Color/ })).toHaveCount(0, { timeout: 15000 });
    await expect(page.locator('[role="treeitem"]').filter({ hasText: 'Left Panel' })).toBeVisible();

    // Keyboard layout control: the bottom-panel separator is focusable and reports its height.
    const separator = page.getByRole('separator', { name: 'Resize bottom panel' });
    await separator.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    const grown = Number(await separator.getAttribute('aria-valuenow'));
    assert.ok(grown > 0, 'The bottom panel separator reports its height after a keyboard resize');
    await page.keyboard.press('ArrowDown');
    assert.ok(Number(await separator.getAttribute('aria-valuenow')) < grown, 'ArrowDown shrinks the bottom panel');

    // Settings persistence: change the frame rate, apply, and confirm it reached disk and survives a restart.
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByRole('tab', { name: 'Video' }).click();
    const frameRate = page.getByLabel('Frame rate');
    await frameRate.fill('24');
    await frameRate.press('Tab');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
    await expect.poll(() => readProjectFrameRate(dataDirectory, collectionId), { timeout: 20000 }).toBe(24);
    await shot(page, 'workspace-settings-saved');
    assert.deepEqual(rendererErrors, [], 'The renderer reported no uncaught errors');

    await closeElectron(app, page);
    app = await launchStream(dataDirectory);
    page = await openWindow(app, rendererErrors);
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByRole('tab', { name: 'Video' }).click();
    await expect(page.getByLabel('Frame rate')).toHaveValue(/^24/);
    await expect(page.getByText('30 FPS')).toHaveCount(0);
    assert.deepEqual(rendererErrors, [], 'The renderer reported no uncaught errors after restart');
  } catch (error) {
    failure = error;
    console.error(error);
  } finally {
    if (app) await closeElectron(app, page);
    await fs.rm(runRoot, { recursive: true, force: true }).catch(() => undefined);
  }
  if (failure) process.exitCode = 1;
  else console.log('stream e2e:ci workspace smoke passed');
}

await main();
