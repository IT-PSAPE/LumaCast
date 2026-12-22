import './fixtures/ipc-harness';
import { SNAPSHOT_TABLE_KEYS, type AppSnapshot } from '@lumacast/protocol';
import { expect, it } from 'vitest';
import { elementInput, join, machine, pngBytes, textElement, type Machine } from './session-project-harness';

type Repo = Machine['repo'];

/** Touches every table: creates, edits, reorders and removes, as the renderer would. */
async function workload(repo: Repo, label: string, image: string) {
  const playlist = (await repo.createPlaylist(`${label} playlist`)).upserts.playlists!.find((row) => row.name === `${label} playlist`)!;
  const separator = (await repo.createSeparator(playlist.id, 'Welcome')).upserts.playlistEntries!.at(-1)!;
  await repo.setSeparatorColor(separator.id, 'red');
  const deck = await repo.createItem({ type: 'presentation', title: `${label} deck`, playlistId: playlist.id });
  const slideId = deck.patch.upserts.slides![0]!.id;
  await repo.createElementsBatch([elementInput(`${label}-a`, slideId), elementInput(`${label}-b`, slideId)]);
  await repo.updateElement({ id: `${label}-a`, x: 40 });
  await repo.createSlide({ presentationId: deck.itemId });
  const copy = (await repo.duplicateSlide(slideId)).upserts.slides!.find((slide) => slide.id !== slideId)!;
  await repo.updateSlideNotes({ slideId: copy.id, notes: 'Slower' });
  await repo.setSlideOrder({ slideId: copy.id, newOrder: 0 });

  const asset = (await repo.createMediaAsset({ name: `${label}.png`, type: 'image', src: image })).upserts.mediaAssets![0]!;
  await repo.updateSlideBackground({ slideId, background: { type: 'image', src: image, mediaAssetId: asset.id, fit: 'cover' } });

  const themes = [];
  for (const themeType of ['presentation', 'lyric', 'overlay'] as const) {
    const { upserts } = await repo.createTheme({ name: `${label} ${themeType}`, themeType, elements: [textElement(`${label}-${themeType}`, 'x')] });
    themes.push((upserts.presentationThemes ?? upserts.lyricThemes ?? upserts.overlayThemes)![0]!);
  }
  await repo.applyThemeToItem(themes[0]!.id, { type: 'presentation', id: deck.itemId });
  const lyric = await repo.saveLyric({
    title: `${label} song`, themeId: themes[1]!.id, blankSlideMode: 'none', slides: [{ text: 'First' }, { text: 'Second' }], playlistId: playlist.id,
  });
  await repo.updateTheme({ id: themes[1]!.id, themeType: 'lyric', name: `${label} words` });
  await repo.syncThemeToLinkedItems(themes[1]!.id, 'lyric');

  const overlay = (await repo.createOverlay({ name: `${label} lower third`, elements: [textElement(`${label}-o`, 'x')] })).upserts.overlays![0]!;
  await repo.applyThemeToOverlay(themes[2]!.id, overlay.id);
  await repo.setOverlayOrder(overlay.id, 0);
  const stage = (await repo.createStage({ name: `${label} stage` })).upserts.stages![0]!;
  await repo.duplicateStage(stage.id);

  const cue = (await repo.createCue({ kind: 'overlay.activate', payload: { overlayId: overlay.id } })).upserts.cues![0]!;
  const automation = (await repo.createAutomation({ name: `${label} on`, steps: [{ kind: 'cue', cueId: cue.id }] })).upserts.automations!
    .find((row) => row.name === `${label} on`)!;
  await repo.createTriggerBinding({ triggerType: 'slide.take', sourceId: slideId, targetType: 'automation', targetId: automation.id });
  const tag = (await repo.createSlideTag({ name: `${label} verse`, colorKey: 'red' })).upserts.slideTags!.find((row) => row.name === `${label} verse`)!;
  await repo.assignSlideTags({ slideIds: [slideId], tagId: tag.id });
  await repo.createTimer({ name: `${label} countdown` });

  const schedule = {
    id: `slide-timing:${deck.itemId}`, kind: 'slide-timing' as const, enabled: false,
    itemRef: { type: 'presentation' as const, id: deck.itemId },
  };
  return { playlist, separator, deck, slideId, copy, asset, lyric, overlay, automation, schedule };
}

async function expectSame(host: Machine, client: Machine, settle: () => Promise<void>): Promise<AppSnapshot> {
  await settle();
  const [left, right] = [await host.library.getSnapshot(), await client.router.base.getSnapshot()];
  expect(right).toEqual(left);
  return left;
}

it('keeps the copy equal to the project whoever edits, through undo, an import and schedules', async () => {
  const [host, client] = [await machine('host'), await machine('client')];
  const image = host.libraryFile(pngBytes('shared'));
  client.libraryFile(pngBytes('shared'));
  await workload(host.repo, 'Before', image.src);
  const own = (await client.repo.createPlaylist('My own')).upserts.playlists;
  const ownLibrary = await client.library.getSnapshot();

  const session = await join(host, client);
  await expectSame(host, client, session.settle);

  const made = await workload(host.repo, 'Host', image.src);
  const mine = await workload(client.repo, 'Client', image.src);
  const full = await expectSame(host, client, session.settle);
  for (const key of SNAPSHOT_TABLE_KEYS) {
    if (key !== 'playbackSchedules') expect(full[key], key).not.toHaveLength(0);
  }

  // Undo of a deletion puts the rows back, through either machine.
  for (const [repo, item] of [[host.repo, mine.deck.itemId], [client.repo, made.deck.itemId]] as const) {
    const before = await repo.getSnapshot();
    const removed = await repo.deletePresentation(item);
    await expectSame(host, client, session.settle);
    const back = (key: 'presentations' | 'slides' | 'slideElements' | 'playlistEntries' | 'triggerBindings') => (
      (before[key] as Array<{ id: string }>).filter((row) => removed.deletes[key]?.includes(row.id))
    );
    const undone = await repo.applyPatch({
      version: 0, deletes: {},
      upserts: {
        presentations: back('presentations'), slides: back('slides'), slideElements: back('slideElements'),
        playlistEntries: back('playlistEntries'), triggerBindings: back('triggerBindings'),
      } as never,
    });
    expect(undone.upserts.presentations).toHaveLength(1);
    await expectSame(host, client, session.settle);
  }

  // Replacing on import touches many tables in one change.
  const manifest = await client.repo.exportBundle({ itemIds: [made.deck.itemId, made.lyric.itemId], automationIds: [made.automation.id] });
  const imported = await client.repo.finalizeImportBundle(manifest, {
    decisions: [{ key: `presentation:${made.deck.itemId}`, action: 'replace' }], connections: [],
  });
  expect(imported.snapshot).toEqual(await expectSame(host, client, session.settle));

  // Timestamps belong to the row, not to the machine that applied it.
  const video = host.libraryFile(pngBytes('video'), 'mp4');
  const movie = (await host.repo.createMediaAsset({ name: 'movie', type: 'video', src: video.src })).upserts.mediaAssets![0]!;
  await session.settle();
  const deck = await client.repo.createItem({ type: 'presentation', title: 'Timed' });
  const schedule = {
    id: `video:${movie.id}`, kind: 'video-sync' as const, enabled: true, videoAssetId: movie.id,
    itemRef: { type: 'presentation' as const, id: deck.itemId },
    markers: [{ id: 'm', timeMs: 20, slideId: deck.patch.upserts.slides![0]!.id }],
  };
  await client.repo.savePlaybackSchedule(schedule);
  await host.repo.savePlaybackSchedule({ ...schedule, enabled: false });
  expect((await expectSame(host, client, session.settle)).playbackSchedules).toHaveLength(1);
  await client.repo.deletePlaybackSchedule(schedule.id);

  // Removals of every kind.
  await client.repo.deleteMediaAsset(mine.asset.id);
  await host.repo.deleteLyric(made.lyric.itemId);
  await client.repo.deletePlaylist(mine.playlist.id);
  await host.repo.deleteOverlay(mine.overlay.id);
  await expectSame(host, client, session.settle);

  expect(session.changes.map((change) => change.seq)).toEqual(session.changes.map((_, index) => index + 1));
  for (const change of session.changes) if (change.kind === 'patch') expect(change.patch.version).toBe(change.seq);

  // Restoring an earlier state replaces the whole project for everyone.
  const earlier = await host.repo.getSnapshot();
  await client.repo.createPlaylist('Later');
  await host.repo.restoreFromSnapshot(earlier);
  await expectSame(host, client, session.settle);
  expect(session.changes.at(-1)!.kind).toBe('reset');

  await client.project.close({ keep: false });
  expect(own).toHaveLength(1);
  expect(await client.repo.getSnapshot()).toEqual(ownLibrary);
  expect(client.sessionFolders()).toEqual([]);
}, 60_000);
