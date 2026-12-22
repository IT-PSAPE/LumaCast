import './fixtures/ipc-harness';
import fs from 'node:fs';
import path from 'node:path';
import { type SessionProjectChange, validateProjectBackup } from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import { EPOCH, join, machine, overTheWire, pngBytes } from './session-project-harness';

// Real file operations on Windows runners can exceed Vitest's five-second default.
if (process.platform === 'win32') vi.setConfig({ testTimeout: 20_000 });

const pair = async () => [await machine('host'), await machine('client')] as const;
const names = async (machineNow: Awaited<ReturnType<typeof machine>>) => (await machineNow.repo.getSnapshot()).playlists.map((row) => row.name).sort();
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('writing to somebody else’s project', () => {
  it('settles a write only once its own change is in the copy', async () => {
    const [host, client] = await pair();
    const session = await join(host, client);
    let open = () => {};
    session.gate.hold = new Promise((resolve) => { open = resolve; });
    let settled = false;
    const write = client.repo.createPlaylist('Mine').then((patch) => { settled = true; return patch; });
    await vi.waitFor(() => expect(session.changes).toHaveLength(1));
    await nextTurn();
    expect(settled).toBe(false);
    expect(await names(client)).toEqual([]);
    open();
    expect(await write).toMatchObject({ version: 1 });
    expect(await names(client)).toEqual(['Mine']);
    expect((await client.library.getSnapshot()).playlists).toEqual([]);
  });

  it('passes on a refusal and what the host answered, and drops what only a renderer adds', async () => {
    const [host, client] = await pair();
    await join(host, client);
    await expect(client.repo.renamePlaylist('nowhere', 'x')).rejects.toThrow();
    const { itemId, patch } = await client.repo.createItem({ type: 'presentation', title: 'Deck' });
    expect(patch.upserts.presentations![0]!.id).toBe(itemId);
    await expect(client.repo.updateMediaAssetMetadata('a', 'b', {} as never)).resolves.toBeNull();
    expect(client.network.write).toHaveBeenCalledTimes(2);
  });

  it('sends a file before the write that needs it, once', async () => {
    const [host, client] = await pair();
    const known = host.libraryFile(pngBytes('known'));
    await host.repo.createMediaAsset({ name: 'known', type: 'image', src: known.src });
    client.libraryFile(pngBytes('known'));
    await join(host, client);
    const mine = client.libraryFile(pngBytes('mine'));
    const deck = await client.repo.createItem({ type: 'presentation', title: 'Deck' });
    const slideId = deck.patch.upserts.slides![0]!.id;

    const { upserts } = await client.repo.createMediaAsset({ name: 'mine', type: 'image', src: mine.src });
    expect(upserts.mediaAssets![0]!.src).toBe(mine.src);
    expect(fs.readFileSync(path.join(host.root, 'media', mine.fileName))).toEqual(pngBytes('mine'));
    for (const src of [mine.src, known.src]) {
      await client.repo.updateSlideBackground({ slideId, background: { type: 'image', src, mediaAssetId: null, fit: 'cover' } });
    }
    expect(client.network.uploadMedia.mock.calls).toEqual([[mine.fileName, path.join(client.root, 'media', mine.fileName)]]);
  });

  it('never tells the host where its own files are', async () => {
    const [host, client] = await pair();
    await join(host, client);
    const own = `${client.root}/private/holiday.png`;
    await client.repo.createMediaAsset({ name: 'x', type: 'image', src: own }).catch(() => {});
    expect(JSON.stringify(client.network.write.mock.calls)).not.toContain(client.root);
  });
});

describe('following changes', () => {
  it('ignores what it has, and refuses a gap, another host and a path', async () => {
    const [host, client] = await pair();
    const { changes, settle } = await join(host, client);
    await host.repo.createPlaylist('One');
    await settle();
    await client.project.applyChange(changes[0]!);
    const next = { ...changes[0]!, seq: 2 };
    await expect(client.project.applyChange({ ...next, seq: 3 })).rejects.toThrow('missing');
    await expect(client.project.applyChange({ ...next, epoch: 9 })).rejects.toThrow('another host');
    await expect(client.project.applyChange({
      epoch: EPOCH, seq: 2, kind: 'patch', patch: { version: 2, deletes: {}, upserts: { mediaAssets: [{
        id: 'a', name: 'a', type: 'image', src: '/etc/passwd', order: 0, createdAt: '', updatedAt: '',
      }] } } as never,
    })).rejects.toThrow('another computer');
    await expect(client.project.applyChange({ ...next, patch: { version: 2, upserts: { nonsense: [] }, deletes: {} } } as never)).rejects.toThrow();
    // None of them moved the position.
    await expect(client.project.applyChange(next)).resolves.toBeUndefined();
  });

  it('catches up from a full copy, and finishes a write that was waiting for it', async () => {
    const [host, client] = await pair();
    const session = await join(host, client);
    session.disconnect();
    await host.repo.createPlaylist('Missed');
    const write = client.repo.createPlaylist('Waiting');
    await vi.waitFor(() => expect(session.changes).toHaveLength(2));
    const { snapshot, ...position } = await host.project.exportSnapshot();
    await client.project.openCopy('session', position, overTheWire(snapshot));
    await expect(write).resolves.toMatchObject({ version: 2 });
    expect(await names(client)).toEqual(['Missed', 'Waiting']);
    expect(client.sessionFolders()).toHaveLength(1);
  });

  it('opens nothing from a snapshot it cannot trust', async () => {
    const [host, client] = await pair();
    await host.project.beginHosting('session', EPOCH);
    const { snapshot, ...position } = await host.project.exportSnapshot();
    const bad = overTheWire(snapshot);
    bad.mediaAssets.push({ id: 'a', name: 'a', type: 'image', src: '/etc/passwd', order: 0, createdAt: '', updatedAt: '' } as never);
    await expect(client.project.openCopy('session', position, bad)).rejects.toThrow('another computer');
    await expect(client.project.openCopy('../../escape', position, overTheWire(snapshot))).rejects.toThrow('cannot be opened');
    expect(client.sessionFolders()).toEqual([]);
    expect(client.router.isLibrary).toBe(true);
    await expect(client.repo.createPlaylist('Still mine')).resolves.toBeDefined();
  });
});

describe('losing the host', () => {
  it.each(['close', 'promote'] as const)('fails writes in flight instead of waiting forever: %s', async (how) => {
    const [host, client] = await pair();
    const session = await join(host, client);
    session.disconnect();
    const write = expect(client.repo.createPlaylist('Unconfirmed')).rejects.toThrow('was not saved');
    await vi.waitFor(() => expect(session.changes).toHaveLength(1));
    await (how === 'close' ? client.project.close({ keep: false }) : client.project.promote(2));
    await write;
    await expect(client.repo.createPlaylist('Next')).resolves.toBeDefined();
  });

  it('goes on from the same position as the next host, and keeps that copy', async () => {
    const [host, client] = await pair();
    const third = await machine('third');
    const { settle } = await join(host, client);
    await host.repo.createPlaylist('Before');
    await settle();
    await client.project.promote(2);
    const follower = client.project;
    expect(await follower.exportSnapshot()).toMatchObject({ epoch: 2, seq: 1 });

    // The third machine follows the new host.
    const { snapshot, ...position } = await follower.exportSnapshot();
    await third.project.openCopy('session', position, overTheWire(snapshot));
    const pending: Promise<void>[] = [];
    follower.onChange((change) => pending.push(third.project.applyChange(overTheWire(change))));
    const added = client.libraryFile(pngBytes('later'));
    await client.repo.createPlaylist('After');
    await client.repo.createMediaAsset({ name: 'later', type: 'image', src: added.src });
    await Promise.all(pending);
    expect(await third.repo.getSnapshot()).toEqual(await client.repo.getSnapshot());
    expect(await client.project.keptCopies()).toEqual([]);

    // Even without being asked: the show ran on it.
    await client.project.close({ keep: false });
    expect(await names(client)).toEqual([]);
    const [copy] = await client.project.keptCopies();
    expect(copy).toMatchObject({ name: 'Sunday' });

    await expect(client.project.saveCopy(copy!.id)).resolves.toBe(false);
    const target = path.join(client.root, 'saved.json');
    client.chooseBackupPath.mockResolvedValue(target);
    await expect(client.project.saveCopy(copy!.id)).resolves.toBe(true);
    const backup = JSON.parse(fs.readFileSync(target, 'utf8')) as object;
    expect(() => validateProjectBackup(backup)).not.toThrow();
    expect(JSON.stringify(backup)).toContain('After');

    // Its files are still needed.
    await client.mediaLibrary.reclaim(client.repo);
    expect(await client.project.libraryFile(added.fileName)).not.toBeNull();
    await client.project.discardCopy(copy!.id);
    expect(client.sessionFolders()).toEqual([]);
    await client.mediaLibrary.reclaim(client.repo);
    expect(await client.project.libraryFile(added.fileName)).toBeNull();
    await expect(client.project.discardCopy('../media')).rejects.toThrow('does not exist');
  });

  it('keeps a follower’s copy when asked, next to a later copy of the same session', async () => {
    const [host, client] = await pair();
    await join(host, client);
    await client.project.close({ keep: true });
    const { snapshot, ...position } = await host.project.exportSnapshot();
    await client.project.openCopy('session', position, overTheWire(snapshot));
    expect(await client.project.keptCopies()).toHaveLength(1);
    await client.project.close({ keep: false });
    expect(await client.project.keptCopies()).toHaveLength(1);
    expect(client.sessionFolders()).toEqual(['session']);
  });

  it('removes what a crash left behind, but not a kept copy', async () => {
    const client = await machine('client');
    for (const id of ['left-over', 'kept']) fs.mkdirSync(path.join(client.root, 'sessions', id), { recursive: true });
    fs.writeFileSync(path.join(client.root, 'sessions', 'kept', 'copy.json'), JSON.stringify({ name: 'Easter', savedAt: 1, files: [] }));
    const { SessionCopies } = await import('../../../apps/cast/main/session/project/session-copies');
    const copies = new SessionCopies(client.root);
    await copies.sweep();
    expect(client.sessionFolders()).toEqual(['kept']);
    expect(await copies.list()).toMatchObject([{ id: 'kept', name: 'Easter' }]);
  });
});

describe('hosting again after giving way to a host that was lost before its copy came', () => {
  it.each(['its own library', 'the copy it was promoted with'])('goes on with %s', async (which) => {
    const [first, second] = await pair();
    const { settle, disconnect } = await join(first, second);
    await first.repo.createPlaylist('Before');
    await settle();
    disconnect();
    const own = which === 'its own library';
    const at = own ? first : second;
    if (!own) await at.project.promote(2);
    const host = (epoch: number, session = 'session') => (own ? at.project.beginHosting(session, epoch) : at.project.promote(epoch));
    const epochNow = own ? EPOCH : 2;
    const database = at.router.base;
    const changes: SessionProjectChange[] = [];
    at.project.onChange((change) => changes.push(change));

    // Nobody hears of this one: the other host has the session.
    await at.repo.createPlaylist('Given way');
    // An import that is still copying does not hold it up, and is numbered in the new epoch.
    let copied = () => {};
    const copying = new Promise<void>((resolve) => { copied = resolve; });
    const importing = at.mediaLibrary.withRepository(at.repo, async (original) => { await copying; return original.createPlaylist('Imported'); });
    await nextTurn();
    await host(5);
    expect(at.router.base).toBe(database);
    const exported = await at.project.exportSnapshot();
    expect(exported).toMatchObject({ epoch: 5, seq: 2 });
    copied();
    await expect(importing).resolves.toMatchObject({ version: 3 });
    await at.project.executeForPeer('createPlaylist', ['From a guest'], { memberId: 'guest', ownsShow: false });
    expect(changes.map(({ epoch, seq }) => [epoch, seq])).toEqual([[epochNow, 2], [5, 3], [5, 4]]);

    // Whoever joins from that snapshot ends up with the same project.
    const third = await machine('third');
    const { snapshot, ...position } = overTheWire(exported);
    await third.project.openCopy('session', position, snapshot);
    for (const change of changes.slice(1)) await third.project.applyChange(overTheWire(change));
    expect(await third.repo.getSnapshot()).toEqual(await at.repo.getSnapshot());

    await expect(host(5)).rejects.toThrow('already open');
    await expect(at.project.beginHosting('another', 6)).rejects.toThrow('already open');
    expect(await at.project.exportSnapshot()).toMatchObject({ epoch: 5, seq: 4 });

    await at.project.close({ keep: false });
    expect(at.router.isLibrary).toBe(true);
    expect(await names(at)).toEqual(own ? ['Before', 'From a guest', 'Given way', 'Imported'] : []);
    expect(await at.project.keptCopies()).toHaveLength(own ? 0 : 1);
    await at.project.beginHosting('session', 1);
    expect(await at.project.exportSnapshot()).toMatchObject({ epoch: 1, seq: 0 });
  });
});

describe('switching while media is being copied', () => {
  it('finishes the file under way in its own library and goes on after the session', async () => {
    const [host, client] = await pair();
    for (const name of ['one', 'two']) {
      await client.library.createMediaAsset({ name, type: 'image', src: client.file(`${name}.png`, pngBytes(name)) });
    }
    let letGo = () => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    const copyFile = fs.promises.copyFile.bind(fs.promises);
    const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (...args) => { await held; return copyFile(...args); });
    client.adoption.start();
    await vi.waitFor(() => expect(copy).toHaveBeenCalledOnce());

    const joining = join(host, client);
    await nextTurn();
    expect(client.router.isLibrary).toBe(true);
    letGo();
    await joining;
    expect(client.router.isLibrary).toBe(false);
    const adopted = async () => (await client.library.getSnapshot()).mediaAssets.filter((asset) => asset.src.startsWith('cast-media:')).length;
    expect(await adopted()).toBe(1);
    expect((await client.repo.getSnapshot()).mediaAssets).toEqual([]);

    await client.project.close({ keep: false });
    await vi.waitFor(async () => expect(await adopted()).toBe(2));
    expect(client.derivatives.pause).toHaveBeenCalledTimes(client.derivatives.resume.mock.calls.length);
    copy.mockRestore();
  });

  it('takes over without waiting for an import, which goes on in the project it now hosts', async () => {
    const [host, client] = await pair();
    const { settle } = await join(host, client);
    await host.repo.createPlaylist('Before');
    await settle();
    let copied = () => {};
    const copying = new Promise<void>((resolve) => { copied = resolve; });
    const importing = client.mediaLibrary.withRepository(client.repo, async (original) => {
      await copying;
      return original.createPlaylist('Imported');
    });
    await nextTurn();
    await client.project.promote(2);
    expect(await client.project.exportSnapshot()).toMatchObject({ epoch: 2, seq: 1 });
    await expect(client.repo.createPlaylist('Meanwhile')).resolves.toMatchObject({ version: 2 });
    copied();
    await expect(importing).resolves.toMatchObject({ version: 3 });
    expect((await names(client)).sort()).toEqual(['Before', 'Imported', 'Meanwhile']);
    expect(await names({ repo: client.library } as never)).toEqual([]);
  });

  it('puts the copy away and opens nothing in its place when the app closes in a session', async () => {
    const [host, client] = await pair();
    await join(host, client);
    await client.project.dispose();
    expect(client.router.isOpen).toBe(false);
    expect(client.sessionFolders()).toEqual([]);
  });
});
