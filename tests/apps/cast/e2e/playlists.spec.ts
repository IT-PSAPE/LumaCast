import { expect, test } from '@playwright/test';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';

test('create and rename a playlist in Show', async ({ page }) => {
  const snapshot: AppSnapshot = {
    presentations: [], lyrics: [], slides: [], slideElements: [], mediaAssets: [],
    overlays: [], presentationThemes: [], lyricThemes: [], overlayThemes: [],
    stages: [], playlists: [], playlistEntries: [], cues: [], automations: [],
    triggerBindings: [],
  };

  // The static renderer has no Electron preload. Supply the IPC calls used by this flow.
  await page.addInitScript((initial: AppSnapshot) => {
    let playlist: AppSnapshot['playlists'][number] | undefined;
    let version = 0;
    function patch(): SnapshotPatch {
      return { version: ++version, upserts: { playlists: playlist ? [playlist] : [] }, deletes: {} };
    }
    const outputs = ['audience', 'stage', 'aux-1', 'aux-2'];
    const api: Record<string, unknown> = {
      getSnapshot: async () => initial,
      getNdiDiagnostics: async () => null,
      getNdiOutputState: async () => Object.fromEntries(outputs.map((name) => [name, false])),
      getNdiOutputConfigs: async () => Object.fromEntries(outputs.map((name) => [name, { senderName: name, withAlpha: false }])),
      agentListThreads: async () => [],
      obsGetSystemMetrics: async () => null,
      updateAppMenuState: async () => undefined,
      createPlaylist: async (name: string) => {
        const now = new Date().toISOString();
        playlist = { id: 'playlist-1', name, icon: null, order: 0, createdAt: now, updatedAt: now };
        return patch();
      },
      renamePlaylist: async (id: string, name: string) => {
        if (!playlist || playlist.id !== id) throw new Error('Playlist not found');
        playlist = { ...playlist, name, updatedAt: new Date().toISOString() };
        return patch();
      },
    };
    const bridge = new Proxy(api, {
      get: (target, key) => typeof key === 'string' && key.startsWith('on')
        ? () => () => undefined
        : Reflect.get(target, key),
    });
    Object.defineProperty(window, 'castApi', { value: bridge });
  }, snapshot);

  await page.goto('/');
  await page.getByRole('button', { name: 'New playlist' }).click();
  const name = page.getByRole('textbox', { name: 'Name' });
  await expect(name).toHaveValue('New Playlist');
  await name.fill('Sunday service');
  await name.press('Enter');
  await expect(page.getByRole('list', { name: 'Playlists' }).getByText('Sunday service', { exact: true })).toBeVisible();
});
