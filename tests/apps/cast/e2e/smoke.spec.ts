import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

// Launch the Cast package so Electron reads its version and main entry from
// apps/cast/package.json. Playwright runs from the workspace root, so the
// app path is root-relative; the electron binary is resolved through the
// Cast workspace for the same reason (the root no longer depends on
// Electron directly, so a bare `import('electron')` would miss).
const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.resolve('apps/cast/package.json'));
const SMOKE_PLAYLIST_NAME = 'Smoke Persistence Playlist';
const SMOKE_PRESENTATION_TITLE = 'Smoke Persistence Presentation';
const APP_TOOLBAR_REGION = '[data-ui-region="app-toolbar"]';
const STARTUP_TIMEOUT_MS = 30_000;

let userDataDir = '';

test.beforeAll(() => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-smoke-'));
});

test.afterAll(() => {
  if (userDataDir) {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

async function launchApp(): Promise<{ app: ElectronApplication; page: Page }> {
  const executablePath = process.env.ELECTRON_BINARY ?? (requireFromCast('electron') as unknown as string);
  const app = await _electron.launch({
    executablePath,
    args: [APP_ENTRY, `--user-data-dir=${userDataDir}`],
  });
  const page = await app.firstWindow();
  await page.locator(APP_TOOLBAR_REGION).waitFor({ state: 'visible', timeout: STARTUP_TIMEOUT_MS });
  return { app, page };
}

test('app starts and persists a playlist, item, and slide across a relaunch on the same user-data directory', async () => {
  test.setTimeout(120_000);

  let createdPlaylistId: string | null;
  let createdItemId: string | null;
  let createdSlideId: string | null;

  const first = await launchApp();
  try {
    const snapshot = await first.page.evaluate(() => window.castApi.getSnapshot());
    expect(snapshot.playlists.some((playlist) => playlist.name === SMOKE_PLAYLIST_NAME)).toBe(false);

    const created = await first.page.evaluate(
      async ({ playlistName, presentationTitle }) => {
        await window.castApi.createPlaylist(playlistName);
        const afterPlaylist = await window.castApi.getSnapshot();
        const playlist = afterPlaylist.playlists.find((item) => item.name === playlistName);
        if (!playlist) return { playlistId: null, itemId: null, slideId: null };

        const { itemId } = await window.castApi.createItem({
          type: 'presentation',
          title: presentationTitle,
          playlistId: playlist.id,
        });
        const next = await window.castApi.getSnapshot();
        const slide = next.slides.find((item) => item.presentationId === itemId);
        return { playlistId: playlist.id, itemId, slideId: slide?.id ?? null };
      },
      { playlistName: SMOKE_PLAYLIST_NAME, presentationTitle: SMOKE_PRESENTATION_TITLE },
    );

    expect(created.playlistId).not.toBeNull();
    expect(created.itemId).not.toBeNull();
    expect(created.slideId).not.toBeNull();
    createdPlaylistId = created.playlistId;
    createdItemId = created.itemId;
    createdSlideId = created.slideId;
  } finally {
    await first.app.close();
  }

  expect(createdPlaylistId).not.toBeNull();
  expect(createdItemId).not.toBeNull();
  expect(createdSlideId).not.toBeNull();

  const second = await launchApp();
  try {
    const persisted = await second.page.evaluate(
      async ({ playlistName, presentationTitle, slideId }) => {
        const snapshot = await window.castApi.getSnapshot();
        const playlist = snapshot.playlists.find((item) => item.name === playlistName);
        const presentation = snapshot.presentations.find((item) => item.title === presentationTitle);
        const slide = snapshot.slides.find((item) => item.id === slideId);
        const entry = playlist
          ? snapshot.playlistEntries.find(
              (row) => row.kind === 'item' && row.playlistId === playlist.id && row.presentationId === presentation?.id,
            )
          : undefined;
        return {
          playlistId: playlist?.id ?? null,
          itemId: presentation?.id ?? null,
          slideId: slide?.id ?? null,
          entryPlaylistId: entry?.playlistId ?? null,
        };
      },
      { playlistName: SMOKE_PLAYLIST_NAME, presentationTitle: SMOKE_PRESENTATION_TITLE, slideId: createdSlideId },
    );

    expect(persisted.playlistId).toBe(createdPlaylistId);
    expect(persisted.itemId).toBe(createdItemId);
    expect(persisted.slideId).toBe(createdSlideId);
    expect(persisted.entryPlaylistId).toBe(createdPlaylistId);
  } finally {
    await second.app.close();
  }
});

test('collapsed Show panes keep the workbench inside the viewport and edge handles still restore them', async () => {
  const { app, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    const panels = page.getByRole('group', { name: 'Panel visibility' });
    const left = page.locator('[data-pane-id="show-left"]');
    const right = page.locator('[data-pane-id="show-right"]');
    const deck = page.getByRole('tab', { name: 'Deck', exact: true });
    await expect(deck).toBeVisible();
    const leftWidth = (await left.boundingBox())!.width;
    const rightWidth = (await right.boundingBox())!.width;
    const documentOverflow = () => page.evaluate(() => {
      const root = document.documentElement;
      return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
    });

    await panels.getByRole('button', { name: 'Hide Left panel' }).click();
    await panels.getByRole('button', { name: 'Hide Right panel' }).click();
    await expect(left).toHaveCount(0);
    await expect(right).toHaveCount(0);
    await expect(deck).toBeVisible();
    await expect.poll(documentOverflow).toEqual([0, 0]);

    await panels.getByRole('button', { name: 'Hide Bottom panel' }).click();
    await expect(deck).toHaveCount(0);
    await expect.poll(documentOverflow).toEqual([0, 0]);
    await panels.getByRole('button', { name: 'Show Bottom panel' }).click();
    await expect(deck).toBeVisible();

    // Double-click inside the expanded hit target, just off the one-pixel rule.
    const rightHandle = page.getByRole('separator', { name: 'Resize show-center', exact: true });
    const handleBounds = (await rightHandle.boundingBox())!;
    await page.mouse.dblclick(handleBounds.x - 4, handleBounds.y + handleBounds.height / 2);
    await expect(right).toBeVisible();
    await expect.poll(async () => (await right.boundingBox())?.width).toBe(rightWidth);

    const leftHandle = page.getByRole('separator', { name: 'Resize show-left', exact: true });
    await leftHandle.focus();
    await expect(leftHandle).toBeFocused();
    await leftHandle.press('Enter');
    await expect(left).toBeVisible();
    await expect.poll(async () => (await left.boundingBox())?.width).toBe(leftWidth);
    await expect.poll(documentOverflow).toEqual([0, 0]);
  } finally {
    await app.close();
  }
});
