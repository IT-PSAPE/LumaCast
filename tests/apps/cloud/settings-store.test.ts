import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { SettingsStore } from '../../../apps/cloud/main/suite/settings-store';

it('keeps the other settings when a saved permission names an app the suite no longer has', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cloud-settings-'));
  try {
    const file = path.join(directory, 'settings.json');
    const grantedAt = '2026-12-01T00:00:00.000Z';
    const cast = { bundleId: 'com.lumacast.app', app: 'cast', grantedAt };
    await writeFile(file, JSON.stringify({
      installScope: 'system', checkOnLaunch: false, checkInBackground: false,
      grants: [cast, { bundleId: 'com.lumacast.retired', app: 'retired', grantedAt }],
    }));
    expect((await SettingsStore.open(file)).get()).toEqual({
      installScope: 'system', checkOnLaunch: false, checkInBackground: false, grants: [cast],
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
