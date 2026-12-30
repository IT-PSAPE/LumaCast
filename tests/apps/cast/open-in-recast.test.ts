import { afterEach, expect, it, vi } from 'vitest';
import type { InstalledApps } from '@lumacast/installed-apps';
import type { InstalledApp } from '@lumacast/suite';
import { createRecastEditor } from '../../../apps/cast/main/stream/recast';

const copy = (version: string): InstalledApp => ({ app: 'recast', version, location: '/opt/Recast', scope: 'system' });
function editorFor(found: InstalledApp | null) {
  const apps = { find: vi.fn(async () => found as InstalledApp | null), open: vi.fn(async () => undefined) } satisfies InstalledApps;
  return { apps, editor: createRecastEditor(apps) };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('offers Recast only when a copy that opens files is installed', async () => {
  expect(await editorFor(copy('0.1.4')).editor.available()).toBe(true);
  expect(await editorFor(copy('0.1.3')).editor.available()).toBe(false);
  expect(await editorFor(null).editor.available()).toBe(false);
  const { apps, editor } = editorFor(null);
  apps.find.mockRejectedValue(new Error('no registry'));
  expect(await editor.available()).toBe(false);
});

it('does not hold the notification up when looking takes long', async () => {
  vi.useFakeTimers();
  const { apps, editor } = editorFor(null);
  apps.find.mockReturnValue(new Promise(() => undefined));
  const answer = editor.available();
  await vi.advanceTimersByTimeAsync(2000);
  expect(await answer).toBe(false);
});

it('looks again before opening, and says in plain words what went wrong', async () => {
  const { apps, editor } = editorFor(copy('0.1.4'));
  await editor.open('/Videos/a.webm');
  expect(apps.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'recast' }), copy('0.1.4'), ['/Videos/a.webm']);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  apps.open.mockRejectedValue(new Error('spawn EACCES'));
  await expect(editor.open('/Videos/a.webm')).rejects.toThrow(/^Recast could not be started\.$/);
  apps.find.mockResolvedValue(null);
  await expect(editor.open('/Videos/a.webm')).rejects.toThrow('Recast is not installed any more.');
});
