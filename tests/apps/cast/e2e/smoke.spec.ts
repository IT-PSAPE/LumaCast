import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';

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

async function expectCenteredEmptyStates(messages: Locator[]) {
  for (const message of messages) {
    await expect(message).toBeVisible();
    await expect.poll(() => message.evaluate((part) => {
      const empty = part.parentElement!;
      const pane = empty.parentElement!.getBoundingClientRect();
      const content = Array.from(empty.children, (child) => child.getBoundingClientRect());
      const left = Math.min(...content.map((rect) => rect.left));
      const right = Math.max(...content.map((rect) => rect.right));
      const top = Math.min(...content.map((rect) => rect.top));
      const bottom = Math.max(...content.map((rect) => rect.bottom));
      return Math.max(
        Math.abs((left + right - pane.left - pane.right) / 2),
        Math.abs((top + bottom - pane.top - pane.bottom) / 2),
      );
    })).toBeLessThanOrEqual(1);
  }
}

test('Edit centers each empty state inside its own pane and keeps the editor controls available', async () => {
  const { app, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.locator('[data-ui-region="item-editor-layout"]');
    const browser = editor.locator('[data-pane-id="slide-list"]');
    const canvas = editor.locator('[data-ui-region="stage-panel"]');
    const layers = editor.locator('[data-pane-id="slide-objects"]');
    const inspector = editor.locator('[data-ui-region="inspector-panel"]');
    await expectCenteredEmptyStates([
      browser.getByText('Pick a presentation or lyric from the menu above to start editing.'),
      canvas.getByText('No slide selected.', { exact: true }),
      layers.getByText('No objects on this slide.', { exact: true }),
      inspector.getByText('No item selected.', { exact: true }),
    ]);

    const selectItem = browser.getByRole('button', { name: 'Select item' });
    await expect(browser.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
    await expect(layers.getByRole('heading', { name: 'Layers' })).toBeVisible();
    await expect(canvas.getByText('Selection', { exact: true })).toBeVisible();
    await expect(editor.locator('[data-ui-region="slide-notes-panel"]').getByRole('textbox')).toBeVisible();
    await expect(inspector.getByRole('tab', { name: 'Item' })).toBeVisible();

    await selectItem.click();
    await page.getByRole('option', { name: 'Welcome Slides', exact: true }).click();
    await browser.getByRole('grid', { name: 'Current slides' }).getByText('1', { exact: true }).click();
    await expect(canvas.locator('canvas').first()).toBeVisible();
    await expect(inspector.getByText('Slide Background', { exact: true })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('Resource editors share centered full-pane empty states and preserve local creation controls', async () => {
  const { app, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    const views = page.getByRole('button', { name: 'More views' });
    const editor = page.locator('[data-ui-region="editor-layout"]');
    async function openView(name: string) {
      await views.click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    }

    await openView('Macros');
    const macroList = editor.locator('[data-pane-id="macro-list"]');
    const macroLayers = editor.locator('[data-pane-id="macro-cues"]');
    const macroCanvas = editor.locator('[data-pane-id="editor-center"]');
    const macroInspector = editor.locator('[data-ui-region="macro-inspector-panel"]');
    await expectCenteredEmptyStates([
      macroList.getByText('No macros yet', { exact: true }),
      macroLayers.getByText('No macro selected.', { exact: true }),
      macroCanvas.getByText('Select a macro to edit', { exact: true }),
      macroInspector.getByText('No macro selected', { exact: true }),
    ]);
    await macroList.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New macro', exact: true }).click();
    await expect(macroCanvas.getByRole('button', { name: 'Add cue' })).toBeVisible();
    await expectCenteredEmptyStates([macroLayers.getByText('No cues yet.', { exact: true })]);
    await macroInspector.getByRole('tab', { name: 'Triggers' }).click();
    await expectCenteredEmptyStates([macroInspector.getByText('No triggers attached', { exact: true })]);

    // At its minimum pane sizes, the cue state must keep its title and allow the instruction to scroll into view.
    const leftResize = page.getByRole('separator', { name: 'Resize editor-left', exact: true });
    for (let attempt = 0; attempt < 10 && (await macroLayers.boundingBox())!.width > 140; attempt += 1) {
      await leftResize.press('Shift+ArrowLeft');
    }
    const layersResize = page.getByRole('separator', { name: 'Resize macro-list', exact: true });
    for (let attempt = 0; attempt < 10 && (await macroLayers.boundingBox())!.height > 160; attempt += 1) {
      await layersResize.press('Shift+ArrowDown');
    }
    await expect.poll(async () => (await macroLayers.boundingBox())?.width).toBeLessThanOrEqual(140);
    await expect.poll(async () => (await macroLayers.boundingBox())?.height).toBeLessThanOrEqual(160);
    await expect.poll(() => macroLayers.getByText('No cues yet.', { exact: true }).evaluate((title) => {
      const state = title.parentElement!;
      state.scrollTop = 0;
      const bounds = title.getBoundingClientRect();
      return bounds.height > 0 && bounds.top >= state.getBoundingClientRect().top - 1;
    })).toBe(true);
    await expect.poll(() => macroLayers.getByText(/Use the canvas's Add cue button/).evaluate((guidance) => {
      const state = guidance.parentElement!;
      state.scrollTop = state.scrollHeight;
      return guidance.getBoundingClientRect().bottom <= state.getBoundingClientRect().bottom + 1;
    })).toBe(true);

    await openView('Stage');
    const stageList = editor.locator('[data-pane-id="stage-list"]');
    const stageLayers = editor.locator('[data-pane-id="stage-objects"]');
    const stageCanvas = editor.locator('[data-ui-region="stage-panel"]');
    const stageInspector = editor.locator('[data-ui-region="inspector-panel"]');
    await expectCenteredEmptyStates([
      stageList.getByText('No stages yet', { exact: true }),
      stageLayers.getByText('No objects on this stage.', { exact: true }),
      stageCanvas.getByText('No stage selected.', { exact: true }),
      stageInspector.getByText('No stage selected.', { exact: true }),
    ]);
    await expect(stageList.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
    await expect(stageLayers.getByRole('heading', { name: 'Layers' })).toBeVisible();
    await expect(stageInspector.getByRole('tab', { name: 'Stage' })).toBeVisible();

    await openView('Overlay');
    await expect(editor.locator('[data-pane-id="overlay-list"]').getByText('Watermark', { exact: true })).toBeVisible();
    await expect(editor.locator('[data-ui-region="stage-panel"] canvas').first()).toBeVisible();

    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Themes', exact: true }).click();
    const themeList = editor.locator('[data-pane-id="theme-list"]');
    await expect(themeList.getByRole('button', { name: 'Create lyric theme', exact: true })).toBeVisible();
    await expect(themeList.getByRole('button', { name: 'Create presentation theme', exact: true })).toBeVisible();
    await expectCenteredEmptyStates([
      editor.locator('[data-pane-id="theme-objects"]').getByText('No objects in this theme.', { exact: true }),
      editor.locator('[data-ui-region="stage-panel"]').getByText('No theme selected.', { exact: true }),
      editor.locator('[data-ui-region="inspector-panel"]').getByText('No theme selected.', { exact: true }),
    ]);
  } finally {
    await app.close();
  }
});
