import './fixtures/ipc-harness';
import fs from 'node:fs';
import { lyricSaveRevision, type SessionProjectChange } from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import { EPOCH, elementInput, join, liveState, machine, overTheWire, pngBytes } from './session-project-harness';

// Real file operations on Windows runners can exceed Vitest's five-second default.
if (process.platform === 'win32') vi.setConfig({ testTimeout: 20_000 });

const EDITOR = { memberId: 'editor', ownsShow: false };
const SHOW = { memberId: 'show', ownsShow: true };

async function hosting(prepare?: (host: Awaited<ReturnType<typeof machine>>) => Promise<unknown>) {
  const host = await machine('host');
  await prepare?.(host);
  await host.project.beginHosting('session', EPOCH);
  const changes: SessionProjectChange[] = [];
  host.project.onChange((change) => changes.push(change));
  return { host, changes };
}

describe('sharing a project', () => {
  it('copies older media into the library before it hosts, and never sends a path', async () => {
    const { host } = await hosting(async (machineBefore) => {
      const found = machineBefore.file('found.png', pngBytes('found'));
      const lost = machineBefore.file('lost é.png', pngBytes('lost'));
      // Straight into the database, the way a project from before the library looks.
      await machineBefore.library.createMediaAsset({ name: 'found', type: 'image', src: found });
      await machineBefore.library.createMediaAsset({ name: 'lost', type: 'image', src: lost });
      fs.rmSync(lost);
      // The pass is already on its way when the session starts.
      machineBefore.adoption.start();
    });
    const { snapshot, epoch, seq } = await host.project.exportSnapshot();
    expect({ epoch, seq }).toEqual({ epoch: EPOCH, seq: 0 });
    const [found, lost] = ['found', 'lost'].map((name) => snapshot.mediaAssets.find((asset) => asset.name === name)!);
    expect(found!.src).toMatch(/^cast-media:\/\/library\/[0-9a-f]{64}\.png$/);
    expect(lost!.src).toMatch(/^session-source:[0-9a-f]{32}\/lost%20%C3%A9\.png$/);
    expect(JSON.stringify(snapshot)).not.toContain(host.root);

    // The token stands for the path on this machine only, and means the same every time.
    const { snapshot: again } = await host.project.exportSnapshot();
    expect(again).toEqual(snapshot);
    const own = (await host.library.getSnapshot()).mediaAssets.find((asset) => asset.name === 'lost')!;
    await host.project.executeForPeer('applyPatch', [{ version: 0, upserts: { mediaAssets: [{ ...lost, name: 'renamed' }] }, deletes: {} }], EDITOR);
    expect(await host.library.getMediaAsset(lost!.id)).toMatchObject({ name: 'renamed', src: own.src });
  });

  it('numbers every committed change once, whoever wrote it, and none that changed nothing', async () => {
    const { host, changes } = await hosting();
    const quiet = await host.project.executeForPeer('createElementsBatch', [[]], EDITOR);
    expect(quiet.seq).toBeNull();
    const writes = await Promise.all([
      host.repo.createPlaylist('One'),
      host.project.executeForPeer('createPlaylist', ['Two'], EDITOR).then(({ result }) => result as { version: number }),
      host.repo.createPlaylist('Three'),
    ]);
    expect(writes.map((patch) => patch.version).sort()).toEqual([1, 2, 3]);
    expect(changes.map((change) => change.seq)).toEqual([1, 2, 3]);
    expect((await host.project.exportSnapshot()).seq).toBe(3);

    // A write that fails takes no number.
    await expect(host.repo.renamePlaylist('nowhere', 'x')).rejects.toThrow();
    await host.repo.createPlaylist('Four');
    expect(changes.at(-1)!.seq).toBe(4);
  });

  it('numbers what thumbnail work and copying in the background write', async () => {
    const { host, changes } = await hosting();
    const { src } = host.libraryFile(pngBytes('measured'));
    const asset = (await host.repo.createMediaAsset({ name: 'a', type: 'image', src })).upserts.mediaAssets![0]!;
    await host.repo.updateMediaAssetMetadata(asset.id, asset.src, { width: 10, height: 20 } as never);
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({ seq: 2, patch: { version: 2, upserts: { mediaAssets: [{ id: asset.id, width: 10 }] } } });
  });

  it('keeps a committed write when somebody listening to it fails', async () => {
    const { host, changes } = await hosting();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    host.project.onChange(() => { throw new Error('socket closed'); });
    await expect(host.repo.createPlaylist('Kept')).resolves.toMatchObject({ version: 1 });
    expect(changes).toHaveLength(1);
  });

  it('gives its own renderer real sources and other machines none of them', async () => {
    const { host, changes } = await hosting();
    const missing = `${host.root}/gone.png`;
    await host.library.createMediaAsset({ name: 'gone', type: 'image', src: missing });
    const asset = (await host.library.getSnapshot()).mediaAssets[0]!;
    await host.repo.applyPatch({ version: 0, upserts: { mediaAssets: [{ ...asset, name: 'still gone' }] }, deletes: {} });
    expect(JSON.stringify(changes)).not.toContain(host.root);
    expect(host.project.localize(changes[0]!)).toMatchObject({ patch: { upserts: { mediaAssets: [{ src: asset.src }] } } });
  });
});

describe('what another machine may ask for', () => {
  it.each(['restoreFromSnapshot', 'restoreProjectBackup', 'updateMediaAssetMetadata', 'getSnapshot', 'exportProjectBackup', 'close', 'constructor', 'toString'])(
    'refuses %s', async (operation) => {
      const { host, changes } = await hosting();
      await expect(host.project.executeForPeer(operation, [{}], SHOW)).rejects.toThrow('cannot be done from another computer');
      expect(changes).toEqual([]);
    },
  );

  it.each([
    ['a path', '/etc/passwd'], ['a file address', 'file:///etc/passwd'], ['a Windows path', 'C:\\secrets\\a.png'],
    ['a library name with a way out', 'cast-media://library/../lumacast.sqlite'], ['a grant', 'cast-media://grant/abc'],
    ['a relative path', '../a.png'],
  ])('refuses %s wherever a source can stand', async (_name, src) => {
    const { host, changes } = await hosting();
    const { deck, asset } = {
      deck: await host.repo.createItem({ type: 'presentation', title: 'Deck' }),
      asset: (await host.repo.createMediaAsset({ name: 'a', type: 'image', src: host.libraryFile(pngBytes('a')).src })).upserts.mediaAssets![0]!,
    };
    const slideId = deck.patch.upserts.slides![0]!.id;
    const background = { type: 'image', src, mediaAssetId: null, fit: 'cover' };
    const before = changes.length;
    const attempts: Array<[string, unknown[]]> = [
      ['createMediaAsset', [{ name: 'x', type: 'image', src }]],
      ['updateMediaAssetSrc', [asset.id, src]],
      ['updateSlideBackground', [{ slideId, background }]],
      ['createStage', [{ name: 's', background }]],
      ['createElement', [{ ...elementInput('e', slideId), type: 'image', payload: { src, fit: 'contain' } }]],
      ['applyPatch', [{ version: 0, upserts: { mediaAssets: [{ ...asset, src }] }, deletes: {} }]],
    ];
    for (const [operation, args] of attempts) {
      await expect(host.project.executeForPeer(operation, args, SHOW), operation).rejects.toThrow();
    }
    expect(changes).toHaveLength(before);
  });

  it('checks every argument as if this machine had sent it', async () => {
    const { host, changes } = await hosting();
    for (const [operation, args] of [
      ['createPlaylist', [42]], ['createTimer', [{ name: 'x', surprise: true }]], ['movePresentation', ['a', 'sideways']],
      ['applyPatch', [{ version: 0, upserts: { unknown: [] }, deletes: {} }]], ['deleteMediaAsset', [null]],
      ['updateMediaAssetSrc', ['a']], ['finalizeImportBundle', [{}, {}]],
    ] as const) {
      await expect(host.project.executeForPeer(operation, [...args], SHOW), operation).rejects.toThrow();
    }
    expect(changes).toEqual([]);
  });

  it('accepts a file only once it has arrived and is what it is said to be', async () => {
    const { host } = await hosting();
    const bytes = pngBytes('uploaded');
    const client = await machine('client');
    const { src, fileName } = client.libraryFile(bytes);
    const create = (type: string) => host.project.executeForPeer('createMediaAsset', [{ name: 'x', type, src }], EDITOR);
    await expect(create('image')).rejects.toThrow('Could not read');
    await host.project.receiveMedia(fileName, fs.createReadStream(`${client.root}/media/${fileName}`), 1_000);
    await expect(create('video')).rejects.toThrow('Expected video media');
    await expect(create('image')).resolves.toMatchObject({ seq: 1 });
    const asset = (await host.library.getSnapshot()).mediaAssets[0]!;
    expect(host.derivatives.scheduleBatch).toHaveBeenCalledWith([asset.id]);
    await host.project.executeForPeer('deleteMediaAsset', [asset.id], EDITOR);
    expect(host.derivatives.invalidateMany).toHaveBeenCalledWith([asset.id]);
  });
});

describe('edits that would change what is live', () => {
  async function onAir() {
    const { host, changes } = await hosting();
    const deck = await host.repo.createItem({ type: 'presentation', title: 'Live deck' });
    const slideId = deck.patch.upserts.slides![0]!.id;
    const spare = (await host.repo.createSlide({ presentationId: deck.itemId })).upserts.slides!.find((slide) => slide.id !== slideId)!;
    const overlay = (await host.repo.createOverlay({ name: 'Logo' })).upserts.overlays![0]!;
    const stage = (await host.repo.createStage({ name: 'Stage' })).upserts.stages![0]!;
    const media = (await host.repo.createMediaAsset({
      name: 'v', type: 'video', src: host.libraryFile(pngBytes('v'), 'mp4').src,
    })).upserts.mediaAssets![0]!;
    const itemRef = { type: 'presentation' as const, id: deck.itemId };
    const live = liveState({
      slide: { itemRef, slideId, playlistEntryId: null }, stageId: stage.id,
      overlays: [{ overlayId: overlay.id, state: 'live', startedAt: 0, autoClearAt: null, exitStartedAt: null, exitStartOpacity: 1, stackOrder: 0 }], video: { ...liveState().video, assetId: media.id },
    });
    const schedule = {
      id: `video:${media.id}`, kind: 'video-sync' as const, enabled: true, videoAssetId: media.id, itemRef,
      markers: [{ id: 'm', timeMs: 5, slideId }],
    };
    const refused: Array<[string, unknown[]]> = [
      ['deletePresentation', [deck.itemId]], ['deleteSlide', [slideId]], ['deleteMediaAsset', [media.id]],
      ['deleteOverlay', [overlay.id]], ['deleteStage', [stage.id]], ['savePlaybackSchedule', [schedule]],
      ['applyPatch', [{ version: 0, upserts: {}, deletes: { slides: [slideId] } }]],
    ];
    return { host, changes, live, refused, slideId, spare, schedule };
  }

  it('refuses them from anyone without the Show role, on the host too', async () => {
    const { host, changes, live, refused } = await onAir();
    host.project.setLiveGuard({ live, selfOwnsShow: false });
    const before = changes.length;
    for (const [operation, args] of refused) {
      const word = /Only the Show operator/;
      await expect(host.project.executeForPeer(operation, args, EDITOR), operation).rejects.toThrow(word);
      await expect((host.repo as unknown as Record<string, (...input: unknown[]) => Promise<unknown>>)[operation]!(...args), operation).rejects.toThrow(word);
    }
    expect(changes).toHaveLength(before);
  });

  it('lets anyone edit what is live and remove what is not', async () => {
    const { host, live, slideId, spare, schedule } = await onAir();
    host.project.setLiveGuard({ live, selfOwnsShow: false });
    await host.project.executeForPeer('createElement', [elementInput('e', slideId)], EDITOR);
    await host.project.executeForPeer('savePlaybackSchedule', [{ ...schedule, enabled: false }], EDITOR);
    await host.project.executeForPeer('deleteSlide', [spare.id], EDITOR);
    host.project.setLiveGuard({ live: liveState(), selfOwnsShow: false });
    await expect(host.repo.deleteSlide(slideId)).resolves.toBeDefined();
  });

  it('loses no live slide to a patch that deletes and adds back the item around it', async () => {
    const { host, live } = await onAir();
    const { itemId } = await host.repo.saveLyric({ title: 'Song', themeId: null, blankSlideMode: 'none', slides: [{ text: 'One' }] });
    const before = await host.library.getSnapshot();
    const lyric = before.lyrics.find((row) => row.id === itemId)!;
    const lyricSlide = before.slides.find((row) => row.lyricId === itemId)!;
    for (const [guarded, key, row] of [
      [live, 'presentations', before.presentations[0]!],
      [liveState({ slide: { itemRef: { type: 'lyric', id: itemId }, slideId: lyricSlide.id, playlistEntryId: null } }), 'lyrics', lyric],
    ] as const) {
      host.project.setLiveGuard({ live: guarded, selfOwnsShow: false });
      const patch = { version: 0, upserts: { [key]: [{ ...row, title: 'Renamed' }] }, deletes: { [key]: [row.id] } };
      await host.project.executeForPeer('applyPatch', [patch], EDITOR);
    }
    const after = await host.library.getSnapshot();
    expect([after.presentations[0]!.title, after.lyrics[0]!.title]).toEqual(['Renamed', 'Renamed']);
    expect(after.slides).toEqual(before.slides);
    expect(after.slideElements).toEqual(before.slideElements);
  });

  it('lets the Show operator do them, wherever they sit', async () => {
    const { host, live, refused } = await onAir();
    host.project.setLiveGuard({ live, selfOwnsShow: false });
    await expect(host.project.executeForPeer(...refused[4]!, SHOW)).resolves.toBeDefined();
    host.project.setLiveGuard({ live, selfOwnsShow: true });
    await expect(host.repo.deleteOverlay(refused[3]![1][0] as string)).resolves.toBeDefined();
  });

  it('refuses a lyric saved without its live slide, and an import that replaces the live item', async () => {
    const { host } = await hosting();
    const { itemId, patch } = await host.repo.saveLyric({
      title: 'Song', themeId: null, blankSlideMode: 'none', slides: [{ text: 'One' }, { text: 'Two' }],
    });
    const [first, second] = patch.upserts.slides!;
    host.project.setLiveGuard({
      live: liveState({ slide: { itemRef: { type: 'lyric', id: itemId }, slideId: first!.id, playlistEntryId: null } }), selfOwnsShow: false,
    });
    const { lyrics, slides: rows, slideElements } = await host.library.getSnapshot();
    const expectedRevision = lyricSaveRevision(lyrics[0]!, rows, new Map(rows.map((slide) => [slide.id, slideElements.filter((element) => element.slideId === slide.id)])));
    const save = (slides: object[]) => host.project.executeForPeer(
      'saveLyric', [{ lyricId: itemId, expectedRevision, title: 'Song', themeId: null, blankSlideMode: 'none', slides }], EDITOR,
    );
    await expect(save([{ id: second!.id, text: 'Two' }])).rejects.toThrow('This slide is live');
    await expect(save([{ id: first!.id, text: 'One!' }])).resolves.toBeDefined();

    const manifest = overTheWire(await host.repo.exportBundle({ itemIds: [itemId] }));
    const input = (action: string) => ({ decisions: [{ key: `lyric:${itemId}`, action }], connections: [] });
    await expect(host.project.executeForPeer('finalizeImportBundle', [manifest, input('replace')], EDITOR)).rejects.toThrow('This lyric is live');
    await expect(host.project.executeForPeer('finalizeImportBundle', [manifest, input('keep-both')], EDITOR)).resolves.toBeDefined();
  });
});

describe('while a session is open', () => {
  it('blocks restoring a backup and freeing space, and allows both afterwards', async () => {
    const [host, client] = [await machine('host'), await machine('client')];
    await join(host, client);
    for (const each of [host, client]) {
      const backup = await each.repo.exportProjectBackup();
      await expect(each.repo.restoreProjectBackup(backup)).rejects.toThrow('Leave the session');
      await expect(each.mediaLibrary.reclaim(each.repo)).rejects.toThrow('Leave the session');
      await each.project.close({ keep: false });
      await expect(each.mediaLibrary.reclaim(each.repo)).resolves.toBeDefined();
    }
    await expect(host.project.executeForPeer('createPlaylist', ['x'], EDITOR)).rejects.toThrow('not hosting');
  });
});
