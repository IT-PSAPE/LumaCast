import { expect, test, type Page } from '@playwright/test';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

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
      await button('Edit').click();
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
      await page.keyboard.press('ArrowRight');
      await expect(status).toHaveText('Live slide 2 of 2');
      await page.keyboard.press('ArrowLeft');
      await expect(status).toHaveText('Live slide 1 of 2');
      await page.getByRole('tab', { name: 'Timers' }).click();
      await button('Add timer').click();
      await button('Start').press('Delete');
      await button('Reset').press('Backspace');
      await button('1').press('ArrowRight');
      await expect(status).toHaveText('Live slide 2 of 2');
      await page.getByRole('group', { name: 'Timer 1', exact: true }).press('Delete');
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
    });

    await withCast(directory, async (page) => {
      await page.getByRole('button', { name: 'Welcome Slides', exact: true }).first().click();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.getByRole('grid', { name: 'Current slides' }).getByRole('button').nth(1).click();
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
      await expect(status).toHaveText('Exported 1 item.');
      await expect.poll(async () => (await stat(itemPath)).size).toBeGreaterThan(0);

      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, workspacePath);
      await page.keyboard.press('ControlOrMeta+Shift+e');
      await expect(status).toHaveText('Exported 1 item plus workspace assets.');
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

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Shortcuts', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
      const newLyric = page.locator('dt').filter({ hasText: /^New Lyric$/ }).locator('..').locator('kbd');
      await expect(newLyric).toHaveText(process.platform === 'darwin' ? 'Cmd+Shift+L' : 'Ctrl+Shift+L');
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('the audio bin records a marker from the focused track with M', async () => {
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
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test('export, inspect and merge a workspace with its playlist in Electron', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-workspace-'));
  try {
    await withCast(directory, async (page, instance) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await instance.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
      }, path.join(directory, 'rehearsal.cst'));

      await expect(button('Sunday Service')).toHaveCount(1);
      await button('Settings').click();
      await button('Import & Export').click();
      await button('Export workspace').click();
      await expect(page.getByText(/Exported 1 item/).first()).toBeVisible();
      await page.getByRole('tab', { name: 'Import', exact: true }).click();
      await button('Choose bundle…').click();
      await expect(page.getByText('No broken local media references in this bundle.')).toBeVisible();
      await button('Import 1 item').click();
      await expect(page.getByText(/Imported 1 item/).first()).toBeVisible();
      await button('Show').click();
      await expect(button('Sunday Service')).toHaveCount(2);
      await button('Sunday Service').last().click();
      await expect(page.getByTestId('playlist-row-drop-surface').getByRole('button')).toHaveText(['Welcome Slides']);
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
      await page.getByRole('button', { name: 'Threads', exact: true }).click();
      await expect(page.getByText('Couldn’t load conversations.')).toBeVisible();
      await rm(threadsPath);
      await mkdir(threadsPath);
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(page.getByText('No conversations yet')).toBeVisible();
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
