import './fixtures/ipc-harness';
import fs from 'node:fs';
import { SESSION_OFF, type AppSnapshot, type SessionProjectChange, type SessionState } from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { SessionProjectPosition } from '../../../apps/cast/main/session/ports';
import { EPOCH, machine, overTheWire, pngBytes, wired } from './session-project-harness';

const CHANGED = 'The project has just changed';
const active = { phase: 'active', sessionName: 'Easter', selfId: 'me', roster: { hostId: 'host', members: [], owners: {} } } as unknown as SessionState;
const joining = { phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Easter', hostName: 'Host', code: null, stage: 'copying' } as SessionState;
type Shared = SessionProjectPosition & { snapshot: AppSnapshot };

/** A guest set up from the same backup as its host, so the same ids are in both projects. */
async function guest() {
  const host = await machine('host');
  const all = await wired();
  const { here, project, onEvent, window } = all;
  await host.library.createPlaylist('Shared');
  await here.library.restoreFromSnapshot(await host.library.getSnapshot());
  await host.project.beginHosting('session', EPOCH);
  const shared = overTheWire(await host.project.exportSnapshot());
  const { id } = shared.snapshot.playlists[0]!;
  here.network.write.mockResolvedValue({ seq: null, result: { version: 0, upserts: {}, deletes: {} } });
  await window.call('getSnapshot');

  const tell = ({ snapshot, ...position }: Shared) => onEvent('project', { ...position, kind: 'reset', snapshot } as SessionProjectChange);
  /** What the network side does once it has a copy. */
  async function open(session = 'session', copy = shared): Promise<void> {
    const { snapshot, ...position } = copy;
    await project.openCopy(session, position, snapshot);
    tell(copy);
    onEvent('state', active);
  }
  const own = async () => (await here.library.getSnapshot()).playlists.map((row) => row.name);
  return { ...all, host, id, shared, open, own, rename: (name: string) => window.call('renamePlaylist', id, name) };
}

async function inSession() {
  const all = await guest();
  await all.open();
  all.window.hear();
  return all;
}

describe('joining', () => {
  it('refuses what the window sent before it heard, reads as well as writes, and takes what comes after', async () => {
    const { here, open, own, rename, window, id } = await guest();
    await open();
    await expect(rename('Meant for the library')).rejects.toThrow(CHANGED);
    await expect(window.call('getProjectOverview')).rejects.toThrow(CHANGED);
    expect(here.network.write).not.toHaveBeenCalled();

    window.hear();
    await rename('Meant for the session');
    expect(here.network.write).toHaveBeenCalledExactlyOnceWith('renamePlaylist', [id, 'Meant for the session']);
    await expect(window.call('getProjectOverview')).resolves.toBeDefined();
    expect(await own()).toEqual(['Shared']);
  });

  it('refuses a request that began before the change and writes after it', async () => {
    const { here, open, window } = await guest();
    let choose = () => {};
    const dialog = new Promise<void>((resolve) => { choose = resolve; });
    const importing = window.ask('createMediaAsset', async () => {
      await dialog;
      return here.mediaLibrary.withRepository(here.repo, (original) => original.createPlaylist('Imported'));
    });
    await open();
    window.hear();
    choose();
    await expect(importing).rejects.toThrow(CHANGED);
    expect(here.network.write).not.toHaveBeenCalled();
  });

  it('knows whose request it is when that had to wait for the library', async () => {
    const { here, open, window, id } = await guest();
    await open();
    const other = window.another();
    await other.call('getSnapshot');
    let letGo = () => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    const cleaning = here.mediaLibrary.exclusively(() => held);
    // Whatever lets go of the library starts it, but it is still the window's that has the copy on screen.
    const queued = other.call('renamePlaylist', id, 'Queued');
    letGo();
    await Promise.all([cleaning, queued]);
    expect(here.network.write).toHaveBeenCalledOnce();
  });
});

describe('leaving', () => {
  it('cancels project work when joining, closing and returning to the library', async () => {
    const { here, project, open, onEvent } = await guest();
    const change = vi.fn();
    here.router.onProjectChange = change;
    await open();
    expect(change).toHaveBeenCalledOnce();
    await project.close({ keep: false });
    expect(change).toHaveBeenCalledTimes(2);
    onEvent('state', SESSION_OFF);
    expect(change).toHaveBeenCalledTimes(3);
  });

  it('reopens the library even if removing the closed copy fails', async () => {
    const { project, onEvent, here, window } = await inSession();
    const remove = vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(new Error('Cannot remove the session copy'));
    try {
      await expect(project.close({ keep: false })).rejects.toThrow('Cannot remove the session copy');
    } finally {
      remove.mockRestore();
    }
    expect(here.router.isOpen).toBe(false);
    onEvent('state', SESSION_OFF);
    expect(here.router.isLibrary).toBe(true);
    window.hear();
    await window.call('getSnapshot');
  });

  it('opens the library only as the window is told, and takes its writes only once it has read it', async () => {
    const { here, project, onEvent, window, rename, own } = await inSession();
    const outcomes: string[] = [];
    let closed = false;
    const closing = project.close({ keep: false }).then(() => { closed = true; });
    while (!closed) {
      await rename('While closing').then(() => outcomes.push('saved'), () => outcomes.push('refused'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await closing;
    expect(new Set(outcomes)).toEqual(new Set(['refused']));
    expect(here.router.isOpen).toBe(false);
    await expect(rename('Closed, not told')).rejects.toThrow(CHANGED);
    await expect(here.repo.renamePlaylist('any', 'The assistant')).rejects.toThrow(CHANGED);
    expect(here.derivatives.resume.mock.calls.length).toBeLessThan(here.derivatives.pause.mock.calls.length);

    onEvent('state', SESSION_OFF);
    expect(here.router.isLibrary).toBe(true);
    await expect(rename('Told, not heard')).rejects.toThrow(CHANGED);
    window.hear();
    // The session is still on screen, and edits that were queued behind it come first.
    await expect(rename('Heard, not read')).rejects.toThrow(CHANGED);
    await expect(window.call('getProjectOverview')).rejects.toThrow(CHANGED);
    expect(await own()).toEqual(['Shared']);

    expect((await window.call('getSnapshot')).playlists).toMatchObject([{ name: 'Shared' }]);
    await rename('Mine');
    expect(await own()).toEqual(['Mine']);
    expect(here.derivatives.pause).toHaveBeenCalledTimes(here.derivatives.resume.mock.calls.length);
  });

  it('does not take a read from before the news for one after it', async () => {
    const { project, onEvent, window, rename, own } = await inSession();
    await project.close({ keep: false });
    const early = window.call('getSnapshot');
    onEvent('state', SESSION_OFF);
    await early;
    await expect(rename('Too early')).rejects.toThrow(CHANGED);
    window.hear();
    await expect(rename('Still too early')).rejects.toThrow(CHANGED);
    await window.call('getSnapshot');
    await rename('Mine');
    expect(await own()).toEqual(['Mine']);
  });

  it('is over at once for a window that never heard of the copy', async () => {
    const { project, onEvent, shared: { snapshot, ...position }, rename, own, window } = await guest();
    onEvent('state', joining);
    await project.openCopy('session', position, snapshot);
    await expect(rename('Not open here')).rejects.toThrow(CHANGED);
    await project.close({ keep: false });
    onEvent('state', SESSION_OFF);
    await rename('Mine');
    window.hear();
    await rename('Mine again');
    expect(await own()).toEqual(['Mine again']);
  });

  it('holds back what the assistant and other apps write until the window has caught up', async () => {
    const { here, id, open, project, onEvent, window, own } = await guest();
    const assistant = () => here.repo.renamePlaylist(id, 'Assistant');
    await open();
    await expect(assistant()).rejects.toThrow(CHANGED);
    window.hear();
    await assistant();
    expect(here.network.write).toHaveBeenCalledOnce();
    await project.close({ keep: false });
    onEvent('state', SESSION_OFF);
    window.hear();
    await expect(assistant()).rejects.toThrow(CHANGED);
    expect(await own()).toEqual(['Shared']);
    await window.call('getSnapshot');
    await assistant();
    expect(await own()).toEqual(['Assistant']);
  });
});

describe('from one session to the next', () => {
  it('takes no late answer for a newer one', async () => {
    const { here, open, project, onEvent, window, rename, own, shared } = await guest();
    await open();
    await project.close({ keep: false });
    onEvent('state', SESSION_OFF);
    await open('another', shared);
    const [first, second, third] = window.sent.flatMap(([, , change]) => (change === undefined ? [] : [change as number]));
    expect(new Set([first, second, third]).size).toBe(3);

    window.answer(first!);
    await expect(rename('One')).rejects.toThrow(CHANGED);
    window.answer(second!);
    await expect(rename('Two')).rejects.toThrow(CHANGED);
    for (const nonsense of [-1, 99, '3', null]) window.answer(nonsense);
    await expect(rename('None')).rejects.toThrow(CHANGED);
    expect(here.network.write).not.toHaveBeenCalled();
    window.answer(third!);
    await rename('Three');
    expect(here.network.write).toHaveBeenCalledOnce();
    expect(await own()).toEqual(['Shared']);
  });

  it('opens nothing between a host stepping down and the copy it gets, even when that fails', async () => {
    const { here, project, onEvent, window, rename, own, shared: { snapshot, ...position } } = await guest();
    await project.beginHosting('mine', EPOCH);
    onEvent('state', active);
    await rename('Hosting');
    await project.close({ keep: false });
    await expect(rename('Stepped down')).rejects.toThrow(CHANGED);
    const bad = { ...snapshot, mediaAssets: [{ id: 'a', name: 'a', type: 'image', src: '/etc/passwd', order: 0, createdAt: '', updatedAt: '' }] } as never;
    await expect(project.openCopy('session', position, bad)).rejects.toThrow('another computer');
    here.openDatabaseFails();
    await expect(project.openCopy('session', position, snapshot)).rejects.toThrow('no room');
    await expect(rename('Failed')).rejects.toThrow(CHANGED);
    expect(here.router.isOpen).toBe(false);

    await project.close({ keep: false });
    onEvent('state', SESSION_OFF);
    window.hear();
    // It showed its own library all along.
    await rename('Mine');
    expect(await own()).toEqual(['Mine']);
    expect(here.derivatives.resume).toHaveBeenCalled();
  });
});

describe('a window that does not answer', () => {
  it.each(['did-navigate', 'render-process-gone'])('starts over after %s, wherever the change had got to', async (gone) => {
    const { here, open, project, onEvent, window, rename, own } = await guest();
    await open();
    window.lose(gone);
    await window.call('getSnapshot');
    await rename('Session');
    expect(here.network.write).toHaveBeenCalledOnce();

    await project.close({ keep: false });
    window.lose(gone);
    let read = false;
    const loading = window.call('getSnapshot').then((snapshot) => { read = true; return snapshot; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // It waits for a project instead of failing to load.
    expect(read).toBe(false);
    onEvent('state', SESSION_OFF);
    expect((await loading).playlists).toMatchObject([{ name: 'Shared' }]);
    window.hear();
    await window.call('getSnapshot');
    await rename('Mine');
    expect(await own()).toEqual(['Mine']);
  });

  it('holds nobody up once it is closed, nor does a second window', async () => {
    const all = await guest();
    const { here, id, window } = all;
    await all.open();
    const other = window.another();
    await other.call('getSnapshot');
    await other.call('renamePlaylist', id, 'Second window');
    await expect(window.call('renamePlaylist', id, 'First window')).rejects.toThrow(CHANGED);
    window.destroyed = true;
    await here.repo.renamePlaylist(id, 'Assistant');
    all.closeWindow();
    await here.repo.renamePlaylist(id, 'Assistant again');
    expect(here.network.write).toHaveBeenCalledTimes(3);
  });
});

it('asks nothing of the window outside a session, or of a host', async () => {
  const { here, project, onEvent, window } = await wired();
  onEvent('state', SESSION_OFF);
  await window.call('getSnapshot');
  onEvent('state', { ...SESSION_OFF, listings: [] } as never);
  await window.call('createPlaylist', 'Mine');
  await project.beginHosting('session', EPOCH);
  const { snapshot, ...position } = await project.exportSnapshot();
  onEvent('project', { ...position, kind: 'reset', snapshot });
  onEvent('state', active);
  await window.call('createPlaylist', 'Hosted');
  await project.close({ keep: false });
  onEvent('state', SESSION_OFF);
  await window.call('createPlaylist', 'Mine again');
  window.hear();
  expect(window.answers).toEqual([]);
  expect(window.sent.every(([, , change]) => change === undefined)).toBe(true);
  expect((await here.library.getSnapshot()).playlists).toHaveLength(3);
});

it('stops copying older media before it waits for a session that is still starting', async () => {
  const { here, sessions, service, project } = await wired();
  for (const name of ['one', 'two', 'three']) {
    await here.library.createMediaAsset({ name, type: 'image', src: here.file(`${name}.png`, pngBytes(name)) });
  }
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  const copyFile = fs.promises.copyFile.bind(fs.promises);
  const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (...args) => { await held; return copyFile(...args); });
  try {
    const starting = project.beginHosting('session', EPOCH);
    await vi.waitFor(() => expect(copy).toHaveBeenCalledOnce());
    service.dispose.mockImplementation(() => starting);
    const quitting = sessions.dispose();
    letGo();
    await quitting;
    expect(copy).toHaveBeenCalledOnce();
  } finally {
    copy.mockRestore();
  }
});
