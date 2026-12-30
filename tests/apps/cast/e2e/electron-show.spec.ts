import { expect, test, type Locator, type Page } from '@playwright/test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RECOVERY_CHANNELS } from '../../../../apps/cast/main/bridge-channels';

const appDir = path.resolve('apps/cast');
const executablePath: string = createRequire(path.join(appDir, 'package.json'))('electron');

async function withCast(directory: string, run: (page: Page, instance: ElectronApplication) => Promise<void>) {
  const noSandbox = process.platform === 'linux' && (process.env.GITHUB_ACTIONS === 'true' || process.env.LAUNCH_SMOKE_NO_SANDBOX === '1');
  const { profileLaunchConfig } = await import('../../../../tool/ci/launch-smoke.mjs');
  const profile = profileLaunchConfig(directory, { noSandbox });
  const instance = await electron.launch({
    executablePath, args: [appDir, ...profile.args],
    env: { ...process.env, ...profile.env, ELECTRON_RENDERER_URL: '' },
  });
  try {
    const page = await instance.firstWindow();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('crash', () => problems.push('Renderer crashed'));
    await run(page, instance);
    expect(problems).toEqual([]);
  } finally {
    await instance.close();
  }
}

test('Show aligns panel headers and keeps bin actions level with their search fields', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-panel-layout-'));
  try {
    await withCast(directory, async (page, instance) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const rect = (locator: Locator) => locator.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      });
      const header = (name: string) => rect(page.locator('header').filter({ has: button(name) }));
      const toolbar = await header('View options');
      expect(toolbar.height).toBe(36);
      expect(await header('New playlist')).toMatchObject({ y: toolbar.y, height: toolbar.height });
      expect((await header('New separator')).height).toBe(toolbar.height);
      for (const name of ['New playlist', 'New separator', 'View options']) {
        expect(await rect(button(name))).toMatchObject({ width: 20, height: 20 });
      }

      const tab = (name: string) => page.getByRole('tab', { name, exact: true });
      const left = await tab('Overlays').evaluate((el) =>
        el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
      const tile = page.getByRole('region', { name: 'Overlays' }).locator('[data-shortcut-id]').first();
      expect((await rect(tile)).x).toBeCloseTo(left);
      const fill = await button('New playlist').evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(fill).not.toBe('rgba(0, 0, 0, 0)');
      const checkActions = async (search: Locator, ...buttons: Locator[]) => {
        const field = await rect(search.locator('..'));
        for (const control of buttons) {
          expect(await rect(control)).toMatchObject({ y: field.y, width: field.height, height: field.height });
          await expect(control).toHaveCSS('background-color', fill);
        }
        return field;
      };
      const drawer = page.locator('[data-ui-region="resource-drawer"]');
      await checkActions(drawer.getByRole('textbox'), drawer.getByRole('button', { name: 'More actions' }));
      for (const [name, asset] of [['Overlays', 'overlay'], ['Stage', 'stage'], ['Automations', 'automation'], ['Timers', 'timer']]) {
        await tab(name).click();
        const search = page.getByPlaceholder(`Search ${asset}s…`, { exact: true });
        const add = button(`Add ${asset}`);
        const more = add.locator('..').getByRole('button', { name: /^More/ });
        const field = await checkActions(search, add, more);
        expect(field.x).toBeCloseTo(left);
      }

      // At minimum width the tab strip scrolls while search and More stay put.
      await instance.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win.isMaximized()) win.unmaximize();
        win.setSize(win.getMinimumSize()[0], win.getSize()[1]);
      });
      await page.reload();
      await expect(tab('Deck')).toBeInViewport({ ratio: 0.99 });
      await tab('Deck').focus();
      await page.keyboard.press('End');
      await expect(tab('Audio')).toHaveAttribute('aria-selected', 'true');
      await expect(tab('Audio')).toBeInViewport({ ratio: 0.99 });
      await expect(drawer.getByRole('button', { name: 'More actions' })).toBeInViewport({ ratio: 0.99 });
      await page.keyboard.press('Home');
      await expect(tab('Deck')).toBeInViewport({ ratio: 0.99 });
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('Audience paints the active slide and clears it without waiting for a media stream', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-display-'));
  try {
    await withCast(directory, async (page, instance) => {
      const displayId = await instance.evaluate(({ screen, app }) => {
        // Exercise the real output window without covering the operator's desktop.
        app.on('browser-window-created', (_event, popup) => {
          popup.showInactive = () => undefined;
        });
        return String(screen.getPrimaryDisplay().id);
      });
      await page.evaluate((displayId) => {
        localStorage.setItem('lumacast.output-channels', JSON.stringify([{
          id: 'audience', name: 'Audience', input: 'show-program', destination: { kind: 'display', displayId },
        }]));
      }, displayId);
      await page.reload();
      const audience = page.locator('[data-output="audience"]');
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).last().click();
      await page.getByRole('button', { name: '1', exact: true }).click();
      const opened = instance.waitForEvent('window');
      await audience.click();
      const popup = await opened;
      await expect(audience).toHaveAttribute('data-output-status', 'live');
      const hasPicture = () => popup.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
        const sample = document.createElement('canvas');
        sample.width = 160;
        sample.height = 90;
        const context = sample.getContext('2d')!;
        context.drawImage(canvas, 0, 0, sample.width, sample.height);
        return context.getImageData(0, 0, sample.width, sample.height).data.some((n, i) => i % 4 !== 3 && n > 40);
      });
      await expect.poll(hasPicture).toBe(true);
      await page.getByRole('button', { name: 'Clear all layers', exact: true }).click();
      await expect.poll(hasPicture).toBe(false);
      await audience.click();
      await expect.poll(() => popup.isClosed()).toBe(true);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('replace a library image and undo and redo without requesting revoked thumbnails', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-images-'));
  try {
    await withCast(directory, async (page, instance) => {
      const failures: number[] = [];
      page.on('response', (response) => {
        if (response.url().startsWith('cast-media:') && !response.ok()) failures.push(response.status());
      });
      await page.getByRole('tab', { name: 'Images' }).click();
      // Generate two local, visually distinguishable fixtures using the running app.
      const first = path.join(directory, 'first.png');
      const second = path.join(directory, 'second.png');
      await page.screenshot({ path: first, clip: { x: 0, y: 0, width: 600, height: 300 } });
      await page.screenshot({ path: second, clip: { x: 0, y: 0, width: 300, height: 600 } });
      await page.locator('input[type=file]').setInputFiles(first);
      const thumbnail = page.getByRole('img', { name: 'first.png', exact: true });
      const orientation = () => thumbnail.evaluate((img: HTMLImageElement) =>
        img.naturalWidth < 600 && img.naturalHeight < 600 ? Math.sign(img.naturalWidth - img.naturalHeight) : 0);
      await expect.poll(orientation).toBe(1);
      await thumbnail.click();
      await expect(page.getByRole('button', { name: 'Clear media layer' })).toBeEnabled();

      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
      }, second);
      await thumbnail.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Replace source…' }).click();
      await expect.poll(orientation).toBe(-1);

      // The resource bin owns local keys. Move focus back to the Show toolbar.
      const show = page.getByRole('button', { name: 'Show', exact: true });
      await show.press('ControlOrMeta+z');
      await expect(page.getByRole('status', { name: 'Status', exact: true })).toHaveText('Undo unavailable while output is live');
      expect(await orientation()).toBe(-1);
      await page.getByRole('button', { name: 'Clear media layer' }).click();
      await show.press('ControlOrMeta+z');
      await expect.poll(orientation).toBe(1);
      await show.press('ControlOrMeta+Shift+z');
      await expect.poll(orientation).toBe(-1);
      expect(failures).toEqual([]);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('edit a deck, advance Program outside a playlist, open Settings by keyboard and reopen saved notes and timing', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-show-'));
  const notes = 'Welcome everyone to the service.';
  try {
    await withCast(directory, async (page) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('Welcome Slides').first().click();
      await page.getByLabel('Application views', { exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
      await button('Add').click();
      await page.getByRole('menuitem', { name: 'New slide' }).click();
      await expect(button('2')).toBeVisible();
      await button('Add').click();
      await page.getByRole('menuitem', { name: 'Slide timing' }).click();
      const duration = page.getByRole('spinbutton', { name: 'Slide 2 duration in seconds' });
      await duration.fill('3.5');
      await button('Save').click();
      await expect(duration).toBeHidden();
      await page.getByRole('textbox', { name: 'Slide notes' }).fill(notes);
      await button('Show').click();

      // The second copy is the direct item in the Deck bin, below the playlist.
      await expect(button('Welcome Slides')).toHaveCount(2);
      await button('Welcome Slides').last().click();
      await button('1').click();
      const status = page.getByRole('status', { name: 'Status', exact: true });
      await expect(status).toHaveText('Live slide 1 of 2');
      const browser = page.locator('[data-shortcut-panel="slide-browser"]');
      await page.keyboard.press('Shift+ArrowRight');
      await expect(status).toHaveText('Live slide 1 of 2');
      await page.keyboard.press('ArrowRight');
      await expect(status).toHaveText('Live slide 2 of 2');
      await page.keyboard.press('ArrowLeft');
      await expect(status).toHaveText('Live slide 1 of 2');
      await page.keyboard.press('2');
      await expect(status).toHaveText('Live slide 2 of 2');
      await page.keyboard.press('1');
      await expect(status).toHaveText('Live slide 1 of 2');
      await page.getByRole('tab', { name: 'Timers' }).click();
      await button('Add timer').click();
      const timer = page.getByRole('group', { name: 'Timer 1', exact: true });
      await timer.press('F2');
      await page.getByRole('textbox', { name: 'Timer name' }).press('Escape');
      await expect(timer).toBeFocused();
      await button('Start').press('Delete');
      await button('Reset').press('Backspace');
      await browser.press('ArrowRight');
      await expect(status).toHaveText('Live slide 2 of 2');
      await timer.press('Delete');
      await expect(page.getByText('Delete "Timer 1"?', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(button('Start')).toBeVisible();
      await button('1').click();
      await expect(status).toHaveText('Live slide 1 of 2');
      await button('Clear all layers').click();
      await expect(button('Clear content layer')).toBeDisabled();

      await button('Settings').press('Enter');
      await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
      await button('Show').click();
      await expect(button('Clear content layer')).toBeDisabled();
      // Close from Settings to exercise the next launch with the same profile.
      await button('Settings').click();
      await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
    });

    await withCast(directory, async (page) => {
      await expect(page.locator('[data-shortcut-panel="slide-browser"]')).toBeVisible();
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      await page.getByLabel('Application views', { exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
      const slides = page.getByRole('grid', { name: 'Current slides' }).getByRole('button');
      await slides.first().click();
      await page.keyboard.press('ArrowDown');
      await expect(slides.nth(1)).toBeFocused();
      await expect(page.getByRole('textbox', { name: 'Slide notes' })).toHaveValue(notes);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Slide timing' }).click();
      await expect(page.getByRole('spinbutton', { name: 'Slide 2 duration in seconds' })).toHaveValue('3.5');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('the Audio and Videos bins distinguish tracks in a WebM container', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-tracks-'));
  try {
    await withCast(directory, async (page) => {
      const select = (name: string) => page.getByRole('tab', { name, exact: true }).click();
      const upload = (name: string) => page.locator('input[type=file]').setInputFiles(path.resolve('tests/apps/cast/fixtures/media', name));
      await select('Videos');
      await upload('audio-only.webm');
      await expect(page.getByRole('status', { name: 'Status', exact: true })).toContainText('Expected video media');
      await select('Audio');
      await upload('audio-only.webm');
      await expect(page.getByText('audio-only.webm', { exact: true }).first()).toBeVisible();
      await select('Videos');
      await upload('video-only.webm');
      await expect(page.getByText('video-only.webm', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('audio-only.webm', { exact: true })).toHaveCount(0);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('file shortcuts create lyrics, separators and playlists without acting through a dialog', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-file-shortcuts-'));
  try {
    await withCast(directory, async (page) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const show = button('Show');
      await show.focus();
      await page.keyboard.press('ControlOrMeta+Shift+l');
      const lyric = page.getByRole('dialog', { name: 'New lyric' });
      const lyrics = lyric.getByRole('textbox', { name: 'Slide 1 lyrics' });
      await expect(lyrics).toBeVisible();
      await lyrics.press('ControlOrMeta+Shift+p');
      await expect(lyric).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(lyric).toBeHidden();
      const playlists = page.getByRole('list', { name: 'Playlists' });
      await expect(playlists.getByRole('button')).toHaveCount(1);
      await expect(playlists.getByRole('button', { name: 'Sunday Service' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);

      await button('Sunday Service').press('ControlOrMeta+Shift+s');
      const name = page.getByRole('textbox', { name: 'Name', exact: true });
      await expect(name).toHaveValue('New Separator');
      await name.fill('Intermission');
      await name.press('Enter');
      await expect(page.getByTestId('playlist-row-drop-surface').getByRole('button', { name: 'Intermission' })).toBeVisible();

      await show.focus();
      await page.keyboard.press('ControlOrMeta+Shift+p');
      await expect(name).toHaveValue('New Playlist');
      await name.fill('Rehearsal');
      await name.press('Enter');
      await expect(playlists.getByText('Rehearsal', { exact: true })).toBeVisible();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('file shortcuts export the selected item and workspace in Electron', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-export-shortcuts-'));
  try {
    await withCast(directory, async (page, instance) => {
      const status = page.getByRole('status', { name: 'Status', exact: true });
      const itemPath = path.join(directory, 'item.cst');
      const workspacePath = path.join(directory, 'workspace.cst');
      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, itemPath);
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      await page.keyboard.press('ControlOrMeta+e');
      const exportDialog = page.getByRole('dialog', { name: 'Export', exact: true });
      await expect(exportDialog).toBeVisible();
      await expect(exportDialog.getByRole('checkbox', { name: 'Welcome Slides', exact: true })).toBeChecked();
      await exportDialog.getByRole('button', { name: 'Export…', exact: true }).click();
      await expect(status).toHaveText('Exported 1 item.');
      await expect.poll(async () => (await stat(itemPath)).size).toBeGreaterThan(0);

      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, workspacePath);
      await page.keyboard.press('ControlOrMeta+Shift+e');
      await expect(exportDialog).toBeVisible();
      await expect(exportDialog.getByRole('checkbox', { name: 'All overlays', exact: true })).toBeChecked();
      await exportDialog.getByRole('button', { name: 'Export…', exact: true }).click();
      await expect(status).toHaveText(/^Exported [\d,]+ items?\.$/);
      await expect.poll(async () => (await stat(workspacePath)).size).toBeGreaterThan(0);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('slide view shortcuts work from a focused slide and appear in Settings', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-view-shortcuts-'));
  try {
    await withCast(directory, async (page) => {
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      const grid = page.getByRole('grid', { name: 'Slides', exact: true });
      const list = page.getByRole('list', { name: 'Slide outline', exact: true });
      await grid.getByRole('button', { name: '1', exact: true }).press('Alt+2');
      await expect(list).toBeVisible();
      await list.getByRole('button', { name: '1', exact: true }).press('Alt+1');
      await expect(grid).toBeVisible();

      const browser = page.locator('[data-shortcut-panel="slide-browser"]');
      await grid.getByRole('button', { name: '1', exact: true }).press('F6');
      await expect(browser).not.toBeFocused();
      await page.keyboard.press('Shift+F6');
      await expect(browser).toBeFocused();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+d');
      await expect(grid.getByRole('button', { name: '2', exact: true })).toBeVisible();

      const status = page.getByRole('status', { name: 'Status', exact: true });
      for (const view of [grid, list]) {
        if (view === list) await page.keyboard.press('Alt+2');
        const first = view.getByRole('button', { name: '1', exact: true });
        const second = view.getByRole('button', { name: '2', exact: true });
        await first.click();
        await expect(browser).toBeFocused();
        await page.keyboard.press('2');
        await expect(status).toHaveText('Live slide 2 of 2');
        await page.keyboard.press('ArrowLeft');
        await expect(status).toHaveText('Live slide 1 of 2');
        await page.keyboard.press('ArrowRight');
        await expect(status).toHaveText('Live slide 2 of 2');

        // Tabbed rows select first. The next Take must use that selection.
        await first.press('Enter');
        await expect(browser).toBeFocused();
        await expect(status).toHaveText('Live slide 2 of 2');
        await page.keyboard.press('Enter');
        await expect(status).toHaveText('Live slide 1 of 2');
        await second.press('Enter');
        await page.keyboard.down('Space');
        await page.keyboard.press('1');
        await page.keyboard.up('Space');
        await expect(status).toHaveText('Live slide 1 of 2');
        await page.keyboard.press('Space');
        await expect(status).toHaveText('Live slide 2 of 2');
      }

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Shortcuts', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
      const newLyric = page.locator('dt').filter({ hasText: /^New Lyric$/ }).locator('..').locator('kbd');
      await expect(newLyric).toHaveText([process.platform === 'darwin' ? 'Cmd' : 'Ctrl', 'Shift', 'L']);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('a video plays on past a damaged spot and can still be scrubbed', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-video-recovery-'));
  try {
    await withCast(directory, async (page) => {
      await page.getByRole('tab', { name: 'Videos', exact: true }).click();
      await page.locator('input[type=file]').setInputFiles(path.resolve('tests/apps/cast/fixtures/media/damaged-middle.mp4'));
      const clip = page.getByRole('region', { name: 'Videos', exact: true }).locator('[data-shortcut-id]').filter({ hasText: 'damaged-middle.mp4' });
      const transport = page.getByRole('region', { name: 'Video transport' });
      const slider = transport.getByRole('slider', { name: 'Video scrubber' });
      const seconds = async () => Number(await slider.getAttribute('aria-valuenow') ?? await slider.inputValue());
      await clip.click();
      await transport.getByRole('button', { name: 'Loop video', exact: true }).click();
      await expect.poll(seconds, { timeout: 15_000 }).toBeGreaterThan(5);
      await expect(slider).toBeEnabled();
      await expect(transport.getByRole('alert')).toHaveCount(0);
      await transport.getByRole('button', { name: 'Pause', exact: true }).click();
      await slider.press('Home');
      await expect.poll(seconds).toBeLessThan(0.1);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('a video with many damaged spots plays to its end and loops, on other pages too', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-video-faults-'));
  try {
    await withCast(directory, async (page) => {
      // Stream may finish flushing and close the window before Playwright acknowledges beforeunload.
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      // Half a minute with a spot every three seconds.
      await page.getByRole('tab', { name: 'Videos', exact: true }).click();
      await page.locator('input[type=file]').setInputFiles(path.resolve('tests/apps/cast/fixtures/media/damaged-often.mp4'));
      await page.getByRole('region', { name: 'Videos', exact: true }).locator('[data-shortcut-id]').filter({ hasText: 'damaged-often.mp4' }).click();
      const slider = page.getByRole('region', { name: 'Video transport' }).getByRole('slider', { name: 'Video scrubber' });
      const seconds = async () => Number(await slider.getAttribute('aria-valuenow') ?? await slider.inputValue());
      await expect(page.getByText('damaged-often.mp4 is damaged')).toBeVisible({ timeout: 15_000 });
      await page.getByRole('button', { name: 'Stream', exact: true }).first().click();
      await page.waitForTimeout(8_000);
      await page.getByRole('button', { name: 'Show', exact: true }).first().click();
      await expect.poll(seconds, { timeout: 20_000 }).toBeGreaterThan(24);
      await expect.poll(seconds, { timeout: 15_000 }).toBeLessThan(10);
      await expect(page.getByRole('region', { name: 'Video transport' }).getByRole('alert')).toHaveCount(0);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('video markers follow a deck outside the playlist and keep Detach visible while scrolling', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-video-sync-'));
  try {
    await withCast(directory, async (page) => {
      const videos = page.getByRole('tab', { name: 'Videos', exact: true });
      await expect(videos).toBeVisible();
      await page.evaluate(async () => {
        const { itemId } = await window.castApi.createItem({ type: 'presentation', title: 'Linked deck' });
        await window.castApi.createSlide({ presentationId: itemId, lyricId: null });
        for (let index = 0; index < 20; index++) {
          await window.castApi.createItem({ type: 'presentation', title: 'Other deck ' + index });
        }
      });
      await page.reload();
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      await videos.click();
      await page.locator('input[type=file]').setInputFiles(path.resolve('tests/apps/cast/fixtures/media/sync-playback.webm'));
      const clip = page.getByRole('region', { name: 'Videos', exact: true }).locator('[data-shortcut-id]').filter({ hasText: 'sync-playback.webm' });
      await clip.click();
      // Arriving in the middle of a click, the thumbnail would lose it if it took the press.
      await expect(clip.locator('img')).toHaveCSS('pointer-events', 'none');
      const transport = page.getByRole('region', { name: 'Video transport' });
      const button = (name: string) => transport.getByRole('button', { name, exact: true });
      await button('Pause').click();
      const slider = transport.getByRole('slider', { name: 'Video scrubber' });
      await expect(slider).toBeEnabled();
      await slider.press('Home');
      await clip.press('Shift+m');
      await expect(transport.getByRole('button', { name: /^Marker/ })).toHaveCount(0);
      await clip.press('m');
      await expect(transport.getByRole('button', { name: /^Marker 1/ })).toBeVisible();
      await slider.press('End');
      await button('Add marker').click();
      await transport.getByRole('button', { name: /^Marker 2/ }).click();
      const seconds = page.getByRole('spinbutton', { name: 'Marker 2 time in seconds' });
      await seconds.fill('1');
      await seconds.press('Enter');
      await page.keyboard.press('Escape');
      await slider.press('Home');

      const syncMenu = page.getByRole('menuitem', { name: 'Sync slides with' });
      await button('More').click();
      await syncMenu.hover();
      const choices = page.getByRole('group', { name: 'Slide decks' });
      const detach = page.getByRole('menuitem', { name: 'Detach' });
      await expect(detach).toBeVisible();
      const before = await detach.boundingBox();
      await choices.evaluate((list) => { list.scrollTop = list.scrollHeight; });
      expect(await choices.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
      await expect(detach).toBeInViewport();
      expect(await detach.boundingBox()).toEqual(before);
      await page.getByRole('menuitemcheckbox', { name: 'Linked deck' }).click();
      await button('Sync').click();
      await expect(button('Synced')).toBeVisible();
      await button('Play').click();
      const browser = page.locator('[data-shortcut-panel="slide-browser"]');
      await expect(browser.getByText('Linked deck', { exact: true })).toBeVisible();
      await expect(browser.locator('[data-show-slide]')).toHaveCount(2);
      await expect(videos).toHaveAttribute('aria-selected', 'true');
      const status = page.getByRole('status', { name: 'Status', exact: true });
      await expect(browser.locator('[data-show-slide][aria-current="step"]')).toHaveText('1');
      await expect(browser.locator('[data-show-slide][aria-current="step"]')).toHaveText('2');
      await button('Pause').click();
      await slider.press('Home');
      await expect(status).toHaveText('Live slide 1 of 2');
      await browser.locator('[data-show-slide]').nth(1).click();
      await expect(button('Sync')).toBeEnabled();
      await expect(browser.locator('[data-show-slide][aria-current="step"]')).toHaveText('2');
      await button('Sync').click();
      await expect(browser.locator('[data-show-slide][aria-current="step"]')).toHaveText('1');
      await button('More').click();
      await syncMenu.press('ArrowRight');
      await detach.click();
      await expect(button('Sync')).toBeDisabled();
      await expect(transport.getByRole('button', { name: /^Marker/ })).toHaveCount(2);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('audio sync reopens the linked lyric deck and skips generated blank slides', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-lyric-sync-'));
  try {
    await withCast(directory, async (page) => {
      const audio = page.getByRole('tab', { name: 'Audio', exact: true });
      await expect(audio).toBeVisible();
      await page.evaluate(() => window.castApi.createItem({ type: 'lyric', title: 'Linked song', blankSlideMode: 'both' }));
      await page.reload();
      await audio.click();
      await page.locator('input[type=file]').setInputFiles(path.resolve('tests/apps/cast/fixtures/media/audio-only.webm'));
      await page.getByRole('button', { name: 'audio-only.webm', exact: true }).click();
      const transport = page.getByRole('region', { name: 'Audio transport' });
      const button = (name: string) => transport.getByRole('button', { name, exact: true });
      const slider = transport.getByRole('slider', { name: 'Audio scrubber' });
      await expect(slider).toBeEnabled();
      await button('Pause').click();
      await slider.press('Home');
      await button('Add marker').click();
      await button('More').click();
      await page.getByRole('menuitem', { name: 'Sync slides with' }).click();
      await page.getByRole('menuitemcheckbox', { name: 'Linked song' }).click();
      await expect(button('Marker 1, 0:00, Slide 2')).toBeVisible();
      await button('Sync').click();
      await expect.poll(() => page.evaluate(async () =>
        (await window.castApi.getSnapshot()).playbackSchedules?.some((s) => s.kind === 'audio-sync' && s.enabled),
      )).toBe(true);
    });
    await withCast(directory, async (page) => {
      await page.getByRole('tab', { name: 'Audio', exact: true }).click();
      await page.getByRole('button', { name: 'audio-only.webm', exact: true }).click();
      const browser = page.locator('[data-shortcut-panel="slide-browser"]');
      await expect(browser.getByText('Linked song', { exact: true })).toBeVisible();
      await expect(browser.locator('[data-show-slide]')).toHaveCount(3);
      await expect(browser.locator('[data-show-slide][aria-current="step"]')).toHaveText('2');
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('audio marker and play/pause shortcuts require the complete gesture', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-audio-shortcut-'));
  try {
    await withCast(directory, async (page) => {
      await page.getByRole('tab', { name: 'Audio', exact: true }).click();
      await page.locator('input[type=file]').setInputFiles(path.resolve('tests/apps/cast/fixtures/media/audio-only.webm'));
      const track = page.getByRole('button', { name: 'audio-only.webm', exact: true });
      await track.click();
      await expect(page.getByRole('slider', { name: 'Audio scrubber' })).toBeEnabled();
      await track.press('m');
      await expect(page.getByRole('button', { name: 'Marker 1, 0:00, Unassigned', exact: true })).toBeVisible();
      const transport = page.getByRole('region', { name: 'Audio transport' });
      const play = transport.getByRole('button', { name: 'Play', exact: true });
      const pause = transport.getByRole('button', { name: 'Pause', exact: true });
      if (await play.isVisible()) await transport.press('Space');
      await expect(pause).toBeVisible();
      await transport.focus();
      await page.keyboard.down('ControlOrMeta');
      await page.keyboard.down('Space');
      await page.keyboard.press('a');
      await page.keyboard.up('Space');
      await page.keyboard.up('ControlOrMeta');
      await expect(pause).toBeVisible();
      await page.keyboard.down('Space');
      await page.keyboard.press('u');
      await page.keyboard.up('Space');
      await expect(pause).toBeVisible();
      await expect(transport.getByRole('button', { name: 'Mute audio', exact: true })).toBeVisible();
      await page.keyboard.down('Space');
      await expect(pause).toBeVisible();
      await page.keyboard.up('Space');
      await expect(play).toBeVisible();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('export, inspect and merge workspace content while preserving its playlist in Electron', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-workspace-'));
  try {
    await withCast(directory, async (page, instance) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const filePath = path.join(directory, 'rehearsal.cst');
      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
      }, filePath);

      await expect(button('Sunday Service')).toHaveCount(1);
      await button('Settings').click();
      await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Import & Export', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Export', exact: true })).toBeVisible();
      await button('Export…').click();
      await expect(page.getByRole('status', { name: 'Status', exact: true })).toHaveText(/^Exported [\d,]+ items?\.$/);
      await expect.poll(async () => (await stat(filePath)).size).toBeGreaterThan(0);

      await button('Choose file…').click();
      const review = page.getByRole('dialog', { name: 'Import rehearsal', exact: true });
      await expect(review).toBeVisible();
      await expect(review.getByText('Welcome Slides', { exact: true })).toBeVisible();
      await review.getByRole('group', { name: 'Welcome Slides', exact: true }).getByRole('button', { name: 'Keep both', exact: true }).click();
      await review.getByRole('button', { name: 'Import', exact: true }).click();
      await expect(page.getByRole('status', { name: 'Status', exact: true })).toHaveText('rehearsal.cst was added.');
      await button('Show').click();
      // Playlists stay local while the imported item is added alongside the original.
      await expect(button('Sunday Service')).toHaveCount(1);
      await button('Sunday Service').click();
      await expect(page.getByTestId('playlist-row-drop-surface').getByRole('button')).toHaveText(['Welcome Slides']);
      await expect(button('Welcome Slides')).toHaveCount(3);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('keyboard reordering announces the playlist row and persists only committed moves', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-keyboard-sort-'));
  const label = 'Intermission';
  const rows = (page: Page) => page.getByTestId('playlist-row-drop-surface').getByRole('button');
  try {
    await withCast(directory, async (page) => {
      await page.getByRole('button', { name: 'New separator', exact: true }).click();
      const input = page.getByRole('textbox', { name: 'Name', exact: true });
      await input.fill(label);
      await input.press('Enter');
      await expect(rows(page)).toHaveText(['Welcome Slides', label]);

      const separator = page.getByRole('button', { name: label, exact: true });
      const announcement = page.getByRole('status', { name: '', exact: true }).filter({ hasText: label });
      async function pickUp(position: number) {
        await separator.press('Space');
        await expect(announcement).toHaveText(`Picked up ${label}. Current position ${position} of 2.`);
        // dnd-kit's keyboard sensor installs its document listener on the
        // next task, after announcing pickup and consuming the initial Space.
        await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
      }
      await pickUp(2);
      await page.keyboard.press('ArrowUp');
      await expect(rows(page)).toHaveText([label, 'Welcome Slides']);
      await page.keyboard.press('Space');
      await expect(announcement).toHaveText(`Dropped ${label} at position 1 of 2.`);
      await expect(page.getByRole('status', { name: 'Status', exact: true })).toHaveText('Moved item');

      await pickUp(1);
      await page.keyboard.press('ArrowDown');
      await expect(rows(page)).toHaveText(['Welcome Slides', label]);
      await page.keyboard.press('Escape');
      await expect(rows(page)).toHaveText([label, 'Welcome Slides']);
    });
    await withCast(directory, async (page) => {
      await expect(rows(page)).toHaveText([label, 'Welcome Slides']);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('conversation history reports inaccessible storage and recovers on Retry', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-threads-'));
  const threadsPath = path.join(directory, 'agent', 'threads');
  try {
    await mkdir(path.dirname(threadsPath), { recursive: true });
    await writeFile(threadsPath, 'Temporarily unavailable');
    await withCast(directory, async (page) => {
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      await page.getByRole('button', { name: 'History', exact: true }).click();
      await expect(page.getByText('Couldn’t load your chats.')).toBeVisible();
      await rm(threadsPath);
      await mkdir(threadsPath);
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(page.getByText('No chats yet')).toBeVisible();
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Audience shows the whole Mac shortcut and registers Option punctuation only after Apply', async () => {
  test.skip(process.platform !== 'darwin', 'Command and Option use the macOS keyboard layout.');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-mac-recorder-'));
  try {
    await withCast(directory, async (page, instance) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
      await page.keyboard.press('Meta+/');
      const system = page.getByRole('region', { name: 'System-wide shortcuts' });
      const audience = system.getByLabel('Toggle Audience shortcut');
      const apply = system.getByRole('button', { name: 'Apply shortcuts' });
      const alert = system.getByRole('alert');
      await expect(system.getByLabel('Start / stop streaming shortcut')).toBeEnabled();
      await audience.focus();
      await expect.poll(() => instance.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+F9'))).toBe(false);
      await page.keyboard.down('Meta');
      await page.keyboard.down('q');
      await expect(alert).toContainText('Cmd+Q is reserved for Quit');
      await page.keyboard.down('w');
      await page.keyboard.up('w');
      await page.keyboard.up('q');
      await page.keyboard.up('Meta');
      await expect(audience).toHaveValue('Cmd+Q+W');
      await expect(alert).toContainText('Cmd+Q+W uses two');
      await expect(apply).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(audience).toHaveValue('');
      await audience.press('Meta+Alt+Shift+Period');
      await expect(audience).toHaveValue('Cmd+Option+Shift+Period');
      await expect(alert).toHaveCount(0);
      const registered = () => instance.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Alt+Shift+Super+.'));
      expect(await registered()).toBe(false);
      await apply.click();
      await expect(system.getByRole('status')).toHaveText('Applied');
      expect(await registered()).toBe(true);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('system shortcuts register before Studio, suspend while recording and work with the window hidden', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-native-shortcuts-'));
  const chord = 'Control+Shift+F8';
  const recordingChord = 'Control+Shift+F7';
  try {
    await withCast(directory, async (page, instance) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
      // A display that is not connected: the output turns on without a network or a window.
      await page.evaluate(() => localStorage.setItem('lumacast.output-channels', JSON.stringify([{
        id: 'audience', name: 'Audience', input: 'show-program', destination: { kind: 'display', displayId: 'not-connected' }, autoStart: false,
      }])));
      await page.reload();
      await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
      // Preserve real OS registration. Save the callback so this test can
      // invoke it without sending a keystroke to another running application.
      await instance.evaluate(({ globalShortcut }, binding) => {
        const register = globalShortcut.register.bind(globalShortcut);
        globalShortcut.register = (key, callback) => {
          const registered = register(key, callback);
          if (registered && key === binding) Reflect.set(globalThis, 'testOutputCallback', callback);
          return registered;
        };
      }, chord);
      await page.keyboard.press('ControlOrMeta+/');
      const system = page.getByRole('region', { name: 'System-wide shortcuts' });
      const audience = system.getByLabel('Toggle Audience shortcut');
      const recording = system.getByLabel('Start / stop recording shortcut');
      await expect(recording).toBeEnabled();
      const registered = (binding: string) => instance.evaluate(({ globalShortcut }, key) => globalShortcut.isRegistered(key), binding);
      const initial = process.platform === 'linux' ? 'Control+Shift+F10' : 'Control+Alt+F10';
      await expect.poll(() => registered(initial)).toBe(true);
      await audience.focus();
      await expect.poll(() => registered(initial)).toBe(false);
      await page.keyboard.press('ControlOrMeta+d');
      await expect(system.getByRole('alert')).toContainText('reserved');
      await page.keyboard.press(chord);
      await recording.press(recordingChord);
      await system.getByRole('button', { name: 'Apply shortcuts' }).click();
      await expect(system.getByRole('status')).toHaveText('Applied');
      await expect.poll(() => registered(chord)).toBe(true);
      await expect.poll(() => registered(recordingChord)).toBe(true);
      expect(await registered(initial)).toBe(false);
      await instance.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.hide();
        if (win.isFocused()) throw new Error('The workbench is still focused');
        const callback = Reflect.get(globalThis, 'testOutputCallback');
        callback();
        callback();
      });
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('lumacast.active-outputs'))).toBe('["audience"]');
      await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
    });
    await withCast(directory, async (page, instance) => {
      await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
      await page.keyboard.press('ControlOrMeta+/');
      await expect(page.getByLabel('Toggle Audience shortcut')).toHaveValue('Ctrl+Shift+F8');
      await expect(page.getByLabel('Start / stop recording shortcut')).toHaveValue('Ctrl+Shift+F7');
      await expect.poll(() => instance.evaluate(({ globalShortcut }, key) => globalShortcut.isRegistered(key), chord)).toBe(true);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('the recovery notice shares one bottom-right stack above the status bar in Show and Stream', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-notifications-'));
  try {
    await withCast(directory, async (page, instance) => {
      // Stream may finish flushing and close the window before Playwright acknowledges beforeunload.
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().waitFor();
      await instance.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => ({ recovered: true, liveState: null }));
      }, RECOVERY_CHANNELS.takeRecoveryInfo);
      await page.reload();
      const stack = page.getByRole('region', { name: 'Notifications' });
      const notice = stack.getByText('Cast recovered from a display crash', { exact: true });
      await expect(notice).toBeVisible();
      const checkPlacement = async () => {
        await expect(stack).toHaveCount(1);
        await expect(notice).toBeVisible();
        const gaps = await stack.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const status = document.querySelector('[data-ui-region="status-bar"]')!.getBoundingClientRect();
          return { right: window.innerWidth - rect.right, bottom: status.top - rect.bottom };
        });
        expect(gaps.right).toBeGreaterThan(0);
        expect(gaps.right).toBeLessThan(32);
        expect(gaps.bottom).toBeCloseTo(gaps.right, 0);
      };
      await checkPlacement();
      await page.keyboard.press('ControlOrMeta+2');
      await expect(page.locator('[data-stream-preview]')).toBeVisible();
      await checkPlacement();
      // The notice about NDI outputs lies on top. Pointing at the pile opens it.
      await stack.getByText('NDI outputs were left off', { exact: true }).hover();
      await stack.getByRole('status').filter({ hasText: 'Cast recovered' }).getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice).toHaveCount(0);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('focus stays on tiles and controls without outlining the surrounding workspace', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-panel-focus-'));
  try {
    await withCast(directory, async (page) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      const panel = (id: string) => page.locator(`[data-shortcut-panel="${id}"]`).first();
      const checkPanel = async (id: string) => {
        const region = panel(id);
        await expect(region).toBeVisible();
        await region.focus();
        await expect(region).toBeFocused();
        await expect(region).toHaveCSS('outline-style', 'none');
        await expect(region).toHaveCSS('box-shadow', 'none');
      };
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      const slide = page.getByRole('grid', { name: 'Slides' }).getByRole('button', { name: '1', exact: true });
      await slide.click();
      await page.keyboard.press('ArrowRight');
      await expect(panel('slide-browser')).toBeFocused();
      await checkPanel('slide-browser');
      await slide.focus();
      await expect(slide).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('F6');
      await page.keyboard.press('Shift+F6');
      await expect(panel('slide-browser')).toBeFocused();
      await checkPanel('slide-browser');
      await checkPanel('playlist');
      const row = panel('playlist').getByRole('button').first();
      await row.focus();
      await expect(row).toBeFocused();
      await expect(row).not.toHaveCSS('box-shadow', 'none');
      await expect(panel('playlist')).toHaveCSS('box-shadow', 'none');
      await page.emulateMedia({ forcedColors: 'active' });
      await expect(row).toHaveCSS('outline-style', 'solid');
      await page.emulateMedia({ forcedColors: 'none' });
      await page.keyboard.press('ControlOrMeta+3');
      await checkPanel('slides');
      await checkPanel('canvas');
      for (const [key, title] of [['4', 'Themes'], ['5', 'Overlays'], ['6', 'Stages']]) {
        await page.keyboard.press(`ControlOrMeta+${key}`);
        await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
        await checkPanel('layers');
        await checkPanel('canvas');
        if (key === '5') await checkPanel('resources');
      }
      await page.keyboard.press('ControlOrMeta+7');
      await checkPanel('flow');
      await checkPanel('steps');
      await page.keyboard.press('ControlOrMeta+2');
      await checkPanel('stream-library');
      await page.getByRole('tab', { name: 'Sources', exact: true }).click();
      await checkPanel('stream-sources');
      await page.getByRole('button', { name: 'Add source', exact: true }).click();
      await page.getByRole('button', { name: 'Color Source', exact: true }).click();
      const library = panel('stream-library');
      await library.getByRole('tab', { name: 'Source', exact: true }).click();
      const tile = library.getByRole('button', { name: 'Color Source', exact: true });
      await tile.press('F2');
      await expect(library.getByRole('textbox', { name: 'Rename source Color Source' })).toBeFocused();
      await page.keyboard.press('Escape');
      await tile.getByText('Color Source', { exact: true }).dblclick();
      const field = library.getByRole('textbox', { name: 'Rename source Color Source' });
      await field.fill('Backdrop');
      await field.press('Enter');
      const renamed = library.getByRole('button', { name: 'Backdrop', exact: true });
      await expect(renamed).toBeFocused();
      await renamed.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(library.getByText('No sources')).toBeVisible();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('renaming keeps the title, tile and surrounding rows in place', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-inline-rename-'));
  try {
    await withCast(directory, async (page) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      const panel = (id: string) => page.locator(`[data-shortcut-panel="${id}"]`).first();
      const geometry = (locator: Locator) => locator.evaluate((element) => {
        const { x, y, height } = element.getBoundingClientRect();
        const row = element.closest('button, [role="button"], [role="treeitem"]')!.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { x, y, height, row: [row.x, row.y, row.width, row.height], font: style.font, spacing: style.letterSpacing };
      });
      const checkRename = async (region: Locator, title: string, label: string) => {
        const text = region.getByText(title, { exact: true }).first();
        await text.hover();
        const original = await geometry(text);
        await text.dblclick();
        const input = region.getByRole('textbox', { name: label, exact: true });
        await expect(input).toBeFocused();
        expect(await geometry(input)).toEqual(original);
        expect(await input.evaluate((field: HTMLInputElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, title.length]);
        await expect(input).toHaveCSS('padding', '0px');
        await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(input).toHaveCSS('outline-style', 'none');
        await expect(input).toHaveCSS('box-shadow', 'none');
        await page.keyboard.type('A much longer name to replace the original text');
        await expect(input).toHaveValue('A much longer name to replace the original text');
        expect(await geometry(input)).toEqual(original);
        await input.press('Escape');
        await expect(text).toBeVisible();
        expect(await geometry(text)).toEqual(original);
      };

      await checkRename(panel('playlist'), 'Sunday Service', 'Name');
      await page.keyboard.press('ControlOrMeta+2');
      await page.getByRole('tab', { name: 'Sources', exact: true }).click();
      const scenes = panel('stream-scenes');
      await checkRename(scenes, 'Scene 1', 'Rename scene Scene 1');
      const library = panel('stream-library');
      await library.getByRole('tab', { name: 'Scene', exact: true }).click();
      await checkRename(library, 'Scene 1', 'Rename scene Scene 1');

      const longName = 'Opening sequence with a long title that wraps across several lines in the scene list';
      await scenes.getByRole('button', { name: 'Scene 1 options' }).click();
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      const name = scenes.getByRole('textbox', { name: 'Rename scene Scene 1' });
      await expect(name).toBeFocused();
      await page.keyboard.type(longName);
      await library.getByRole('tab', { name: 'Scene', exact: true }).click();
      await expect(library.getByText(longName, { exact: true })).toBeVisible();
      await checkRename(scenes, longName, `Rename scene ${longName}`);
      await page.getByRole('button', { name: 'Add source', exact: true }).click();
      await page.getByRole('button', { name: 'Color Source', exact: true }).click();
      await checkRename(panel('stream-sources'), 'Color Source', 'Rename source Color Source');
      await library.getByRole('tab', { name: 'Source', exact: true }).click();
      await checkRename(library, 'Color Source', 'Rename source Color Source');
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('page keys, focused Stream commands and Space cancellation stay local in Electron', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-page-keys-'));
  try {
    await withCast(directory, async (page) => {
      // Studio has a native quit gate. Electron can close the target before
      // Playwright receives the acknowledgement for the beforeunload dialog.
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      const settings = page.getByRole('button', { name: 'Settings', exact: true });
      await settings.focus();
      await page.keyboard.down('Space');
      await page.keyboard.press('a');
      await page.keyboard.up('Space');
      await settings.press('Shift+Space');
      await settings.press('Shift+Enter');
      await expect(page.getByRole('navigation', { name: 'Settings' })).toBeHidden();
      await settings.press('Space');
      await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
      await page.keyboard.press('ControlOrMeta+2');
      const preview = page.locator('[data-stream-preview]');
      await expect(preview).toBeVisible();
      await page.getByRole('tab', { name: 'Sources', exact: true }).click();
      await expect(page.locator('[data-shortcut-panel="stream-sources"]')).toBeVisible();
      await page.getByRole('tab', { name: 'Mixer', exact: true }).click();
      await expect(page.locator('[data-shortcut-panel="stream-mixer"]')).toBeVisible();
      const scenes = page.locator('[data-shortcut-panel="stream-scenes"]');
      await scenes.getByRole('button', { name: /Scene 1/ }).first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      await expect(scenes.getByRole('textbox', { name: /Rename scene/ })).toBeFocused();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('Opening scene');
      await page.keyboard.press('Enter');
      await expect(scenes.getByRole('button', { name: /Opening scene/ }).first()).toBeFocused();
      const library = page.locator('[data-shortcut-panel="stream-library"]');
      await library.press('ControlOrMeta+f');
      const search = library.getByLabel('Search', { exact: true });
      await expect(search).toBeFocused();
      await search.press('ControlOrMeta+1');
      await expect(library).toBeVisible();
      await library.press('ControlOrMeta+1');
      await expect(page.locator('[data-shortcut-panel="slide-browser"]')).toBeVisible();
      await page.keyboard.press('ControlOrMeta+,');
      await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('the Transition keys swap Preview and Program from anywhere on the Stream page, except while typing', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-stream-transition-'));
  try {
    await withCast(directory, async (page) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      await page.getByRole('button', { name: 'Stream', exact: true }).first().click();
      const names = page.locator('[data-stage-scene]');
      await expect(names).toHaveCount(2);
      const monitors = (preview: string, program: string) => expect(names).toHaveText([preview, program]);
      const scenes = page.locator('[data-shortcut-panel="stream-scenes"]');
      const scene = (name: string) => scenes.locator('[data-stream-row="scene"]').filter({ hasText: name }).first();
      const transition = page.getByRole('button', { name: 'Transition scene', exact: true });
      const settled = () => expect(page.locator('[data-stream-preview]')).toBeVisible();
      await page.keyboard.press('ControlOrMeta+n');
      await monitors('Scene 2', 'Scene 1');
      await settled();

      // The scene keeps the focus it got from the click.
      await scene('Scene 2').click();
      await page.keyboard.press('ControlOrMeta+Enter');
      await monitors('Scene 1', 'Scene 2');
      // Nothing has focus.
      await expect(transition).toBeEnabled();
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await page.keyboard.press('ControlOrMeta+Enter');
      await monitors('Scene 2', 'Scene 1');
      // The button itself must not count twice.
      await expect(transition).toBeEnabled();
      await transition.focus();
      await page.keyboard.press('ControlOrMeta+Enter');
      await monitors('Scene 1', 'Scene 2');
      await expect(transition).toBeEnabled();
      await transition.click();
      await monitors('Scene 2', 'Scene 1');

      await expect(transition).toBeEnabled();
      const message = page.getByPlaceholder('Message the stage');
      await message.fill('Two minutes left');
      await message.press('ControlOrMeta+Enter');
      await monitors('Scene 2', 'Scene 1');

      // The scene on Program is changed in Preview, so both keep their place and only its changes go out.
      await scene('Scene 1').click();
      await monitors('Scene 1', 'Scene 1');
      await expect(transition).toBeDisabled();
      await page.keyboard.press('ControlOrMeta+Enter');
      await monitors('Scene 1', 'Scene 1');
      await page.getByRole('tab', { name: 'Sources', exact: true }).click();
      await page.getByRole('button', { name: 'Add source', exact: true }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Text', exact: true }).click();
      await expect(transition).toBeEnabled();
      await page.keyboard.press('ControlOrMeta+Enter');
      await monitors('Scene 1', 'Scene 1');
      await expect(transition).toBeDisabled();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('an online video plays in Program like a media file and is still there after a restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-online-video-'));
  const clip = await readFile(path.resolve('tests/apps/cast/fixtures/media/sync-playback.webm'));
  // A page as a platform has it: the video among other things, with its own controls.
  const server = createServer((request, response) => {
    if (request.url !== '/clip.webm') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<h1>Watch next</h1><video src="/clip.webm" controls muted width="96"></video>');
      return;
    }
    const [from, to] = (/bytes=(\d+)-(\d*)/.exec(request.headers.range ?? '')?.slice(1) ?? ['0', '']).map(Number);
    const last = Math.min(to || clip.length - 1, clip.length - 1);
    response.writeHead(206, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${last}/${clip.length}`, 'content-length': last - from + 1 });
    response.end(clip.subarray(from, last + 1));
  });
  try {
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const link = `http://127.0.0.1:${(server.address() as AddressInfo).port}/watch`;
    await withCast(directory, async (page, instance) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('Stream').first().click();
      await page.getByRole('tab', { name: 'Sources', exact: true }).click();
      await button('Add source').first().click();
      await button('Online Video').click();
      await page.getByRole('textbox', { name: 'Video link' }).fill(link);
      await page.keyboard.press('Enter');
      // It waits at its start in Preview.
      await expect(button('Play video')).toBeEnabled({ timeout: 20000 });
      const time = page.getByTestId('stage-media-time');
      await expect(time).toHaveText('0:00 / 0:02');
      const video = () => instance.evaluate(async ({ webContents }, address) => {
        const page = webContents.getAllWebContents().find((contents) => contents.getURL() === address);
        return await page?.executeJavaScript(`(() => {
          const video = document.querySelector('video');
          const { width, height } = video.getBoundingClientRect();
          return { controls: video.controls, muted: video.muted, paused: video.paused, fills: width === innerWidth && height === innerHeight };
        })()`) as unknown;
      }, link);
      expect(await video()).toEqual({ controls: false, muted: false, paused: true, fills: true });

      await button('Transition scene').click();
      await expect(button('Pause video')).toBeVisible();
      await expect(button('Replay video')).toBeVisible();
      await expect(time).toHaveText('0:02 / 0:02');
      await button('Replay video').click();
      await button('Pause video').click();
      await expect(button('Play video')).toBeVisible();
      await expect.poll(video).toMatchObject({ paused: true });
      await button('Stop video').click();
      await expect(time).toHaveText('0:00 / 0:02');
      await page.getByRole('tab', { name: 'Mixer', exact: true }).click();
      await expect(page.getByText('127.0.0.1 video').first()).toBeVisible();
    });
    await withCast(directory, async (page) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      await page.getByRole('button', { name: 'Stream', exact: true }).first().click();
      await expect(page.getByRole('button', { name: /^(Play|Pause) video$/ })).toBeEnabled({ timeout: 20000 });
    });
  } finally {
    server.close();
    await rm(directory, { force: true, recursive: true });
  }
});

test('a cold Stream shortcut opens setup once, then the mounted Studio saves the revised binding', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-stream-shortcuts-'));
  try {
    await withCast(directory, async (page, instance) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
      await page.keyboard.press('ControlOrMeta+/');
      const field = page.getByLabel('Start / stop streaming shortcut');
      await expect(field).toBeEnabled();
      await instance.evaluate(({ globalShortcut }) => {
        const register = globalShortcut.register.bind(globalShortcut);
        globalShortcut.register = (key, callback) => {
          const registered = register(key, callback);
          if (registered && key === 'Control+Shift+F7') Reflect.set(globalThis, 'testStreamCallback', callback);
          return registered;
        };
      });
      await field.press('Control+Shift+F7');
      const apply = page.getByRole('button', { name: 'Apply shortcuts' });
      await apply.click();
      await expect(page.getByText('Applied', { exact: true })).toBeVisible();
      await page.keyboard.press('ControlOrMeta+1');
      await expect(page.locator('[data-shortcut-panel="slide-browser"]')).toBeVisible();
      // This profile has no destinations. The Stream shortcut must open setup
      // and never attempt to start a broadcast.
      await instance.evaluate(() => { Reflect.get(globalThis, 'testStreamCallback')(); });
      const dialog = page.getByRole('dialog', { name: 'Stream settings' });
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await page.keyboard.press('ControlOrMeta+/');
      await expect(field).toHaveValue('Ctrl+Shift+F7');
      await field.press('Control+Shift+F8');
      await apply.click();
      await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    });
    await withCast(directory, async page => {
      await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
      await page.keyboard.press('ControlOrMeta+/');
      await expect(page.getByLabel('Start / stop streaming shortcut')).toHaveValue('Ctrl+Shift+F8');
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('editor page keys and canvas history operate on the visible draft', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-draft-shortcuts-'));
  try {
    await withCast(directory, async page => {
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      await page.keyboard.press('ControlOrMeta+3');
      await page.getByRole('grid', { name: 'Current slides' }).getByRole('button', { name: '1', exact: true }).press('Enter');
      const canvas = page.locator('[data-shortcut-panel="canvas"]');
      await expect(canvas.getByRole('button', { name: 'Add shape' })).toBeVisible();
      const objects = canvas.getByRole('option');
      const count = await objects.count();
      await canvas.press('Shift+r');
      await expect(objects).toHaveCount(count);
      await canvas.press('r');
      await expect(objects).toHaveCount(count + 1);
      // Click through the keyboard overlay into the rendered shape.
      const selected = canvas.getByRole('option', { selected: true });
      const bounds = await selected.boundingBox();
      if (!bounds) throw new Error('The new shape has no bounds');
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await expect(canvas).toBeFocused();
      const width = page.getByLabel('Width', { exact: true });
      const initialWidth = Number(await width.inputValue());
      await page.keyboard.press('Alt+ArrowRight');
      await expect(width).toHaveValue(String(initialWidth + 1));
      await page.keyboard.press('ControlOrMeta+z');
      await expect(width).toHaveValue(String(initialWidth));
      await canvas.press('ControlOrMeta+d');
      await expect(objects).toHaveCount(count + 2);
      await canvas.press('ControlOrMeta+z');
      await expect(objects).toHaveCount(count + 1);
      await canvas.press('ControlOrMeta+Shift+z');
      await expect(objects).toHaveCount(count + 2);
      await canvas.press('ControlOrMeta+s');
      await expect(page.getByRole('status', { name: 'Status', exact: true })).toHaveText('Slide changes pushed');
      await canvas.press('ControlOrMeta+z');
      await expect(objects).toHaveCount(count);
      await canvas.press('ControlOrMeta+Shift+z');
      await expect(objects).toHaveCount(count + 2);
      const layout = page.locator('[data-ui-region="editor-layout"]');
      for (const [digit, title] of [['4', 'Themes'], ['5', 'Overlays'], ['6', 'Stages']]) {
        await page.keyboard.press('ControlOrMeta+' + digit);
        await expect(layout.getByText(title, { exact: true }).first()).toBeVisible();
      }
      await page.keyboard.press('ControlOrMeta+7');
      await expect(page.locator('[data-automation-editor]')).toBeVisible();
      await page.keyboard.press('ControlOrMeta+1');
      await expect(page.locator('[data-shortcut-panel="slide-browser"]')).toBeVisible();
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('a Stream source is selected, moved and typed into on Preview, and in the scene editor with Studio mode off', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-stream-canvas-'));
  try {
    await withCast(directory, async (page) => {
      page.on('dialog', dialog => { void dialog.accept().catch(() => {}); });
      await page.getByRole('button', { name: 'Stream', exact: true }).first().click();
      const preview = page.locator('[data-stream-preview]');
      await expect(preview).toBeVisible();
      await page.getByRole('tab', { name: 'Sources', exact: true }).click();
      await page.getByRole('button', { name: 'Add source', exact: true }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Text', exact: true }).click();
      // Shortcuts are ignored until the closing dialog has left the page.
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const selection = page.locator('[data-selection-box]');
      const editOn = async (canvas: Locator, text: string) => {
        if (await selection.count()) await canvas.press('Escape');
        await expect(selection).toHaveCount(0);
        // A new text source covers the top of the canvas.
        const box = (await canvas.boundingBox())!;
        const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.2];
        await page.mouse.click(x, y);
        await expect(selection).toBeVisible();
        const before = (await selection.boundingBox())!;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 20, { steps: 4 });
        await page.mouse.move(x, y + 40, { steps: 4 });
        await page.mouse.up();
        await expect.poll(async () => (await selection.boundingBox())!.y - before.y).toBeGreaterThan(25);
        await page.mouse.dblclick(x, y + 40);
        const input = canvas.getByRole('textbox');
        await expect(input).toBeFocused();
        await page.keyboard.type(text);
        await page.keyboard.press('ControlOrMeta+Enter');
        await expect(input).toHaveCount(0);
        await expect(canvas).toBeFocused();
        await canvas.press('Enter');
        await expect(input).toHaveValue(text);
        await input.press('Escape');
        return before.y;
      };
      const before = await editOn(preview, 'On Preview');
      await preview.press('ControlOrMeta+z');
      await preview.press('ControlOrMeta+z');
      await expect.poll(async () => Math.abs((await selection.boundingBox())!.y - before)).toBeLessThan(1);
      await page.getByRole('button', { name: 'Studio mode', exact: true }).click();
      await expect(preview).toHaveCount(0);
      await expect(page.getByRole('tab', { name: 'Sources', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Transition', exact: true })).toHaveCount(0);
      // Program is only watched.
      const program = (await page.locator('.program-slot').boundingBox())!;
      await page.mouse.click(program.x + program.width / 2, program.y + program.height * 0.2);
      await expect(selection).toHaveCount(0);
      const scene = page.locator('[data-shortcut-panel="stream-scenes"]').getByRole('button', { name: /^Scene 1/ }).first();
      await scene.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Edit scene' });
      const save = editor.getByRole('button', { name: 'Update Program', exact: true });
      await expect(save).toBeDisabled();
      const canvas = editor.locator('[data-shortcut-panel="stream-canvas"]');
      const start = (await canvas.boundingBox())!;
      await page.mouse.click(start.x + start.width / 2, start.y + start.height * 0.2);
      const top = (await selection.boundingBox())!.y;
      await canvas.press('Shift+ArrowDown');
      await expect.poll(async () => (await selection.boundingBox())!.y).toBeGreaterThan(top);
      await editOn(canvas, 'Edited');
      // Escape first lets go of the source; with a change, closing asks.
      await expect(selection).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(selection).toHaveCount(0);
      await page.keyboard.press('Escape');
      const discard = page.getByRole('alertdialog', { name: 'Discard changes?' });
      await discard.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(editor).toBeVisible();
      await save.click();
      await expect(editor).toHaveCount(0);
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('Observability keeps its toolbars whole at every width, and only its text can be selected', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-observability-'));
  try {
    await withCast(directory, async (page, instance) => {
      // The page follows a new window size a little later, and nothing can be measured until it has.
      const size = async (width: number, height: number) => {
        const content = await instance.evaluate(({ BrowserWindow }, [w, h]) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (win.isMaximized()) win.unmaximize();
          win.setSize(w || win.getMinimumSize()[0], h || win.getMinimumSize()[1]);
          return win.getContentSize();
        }, [width, height]);
        await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual(content);
      };
      const settled = async (locator: Locator) => {
        let last = '';
        await expect.poll(async () => {
          const previous = last;
          last = JSON.stringify(await locator.boundingBox());
          return last === previous;
        }).toBe(true);
        return (await locator.boundingBox())!;
      };
      const tab = (name: string) => page.getByRole('tab', { name, exact: true });
      const toolbar = (name: string) => page.getByRole('group', { name, exact: true });
      const drag = async (from: Locator, to: Locator) => {
        const [a, b] = [await settled(from), await settled(to)];
        await page.mouse.move(a.x + 2, a.y + a.height / 2);
        await page.mouse.down();
        await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 5 });
        // A busy page can leave out some of the steps, so it ends with another small one.
        await page.mouse.move(b.x + b.width - 1, b.y + b.height / 2);
        await page.mouse.up();
      };
      const selected = () => page.evaluate(() => window.getSelection()!.toString());

      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).last().waitFor();
      await size(1440, 900);
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).last().click();
      await page.getByRole('button', { name: '1', exact: true }).click();
      await page.getByRole('button', { name: /Settings/ }).first().click();
      await page.getByRole('button', { name: 'Observability', exact: true }).click();
      await tab('Logs').click();
      const refresh = toolbar('Logs').getByRole('button', { name: 'Refresh' });
      const levels = toolbar('Logs').getByRole('group', { name: 'Level' });
      const middle = async (locator: Locator) => { const box = await settled(locator); return box.y + box.height / 2; };
      for (const [width, height] of [[1440, 900], [0, 0]]) {
        await size(width, height);
        await tab('Logs').click();
        expect(Math.abs(await middle(levels) - await middle(refresh))).toBeLessThan(2);
        // The track ends where its last item does.
        const gap = await levels.evaluate((track) => track.getBoundingClientRect().right - track.lastElementChild!.getBoundingClientRect().right);
        expect(gap).toBeLessThan(4);
        await tab('Events').click();
        const { height: row, width: bar } = await settled(toolbar('Events'));
        expect(row).toBeLessThan(32);
        expect(await toolbar('Events').evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(Math.ceil(bar));
      }

      await size(1440, 900);
      await drag(page.getByRole('heading', { name: 'Settings' }), tab('Events'));
      expect(await selected()).toBe('');
      // A new event on top would move the row while it is dragged over.
      await toolbar('Events').getByRole('combobox').click();
      await page.getByRole('option', { name: 'Slides', exact: true }).click();
      const slide = page.getByRole('list', { name: 'Events' }).getByRole('listitem').filter({ hasText: 'Slide shown' });
      await drag(slide.getByText('Slide shown'), slide.getByText('Welcome Slides'));
      await expect.poll(selected).toContain('Slide shown');
      await page.mouse.click(700, 66);
      await expect.poll(selected).toBe('');

      await page.getByRole('button', { name: 'Account', exact: true }).click();
      const name = page.getByRole('textbox', { name: 'Name' });
      await name.fill('Control room');
      await name.press('ControlOrMeta+a');
      await name.press('ControlOrMeta+x');
      await expect(name).toHaveValue('');
      await name.press('ControlOrMeta+v');
      await expect(name).toHaveValue('Control room');
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
