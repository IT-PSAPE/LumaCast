import { SESSION_REFUSALS } from '@lumacast/protocol';
import { isDeepStrictEqual } from 'node:util';
import { mediaSyncAssetId, type PlaybackSchedule } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import type {
  AppSnapshot, BundleImportInput, BundleManifest, LyricSaveInput, SessionLiveState, SnapshotPatch, StoredPlaybackSchedule,
} from '@lumacast/protocol';
import type { PersistenceServiceLike } from '../../persistence/persistence-protocol';
import type { PersistenceWriteOperation } from './operations';

/** Tables whose rows can be on screen, in the order their name is used to refuse. */
const LIVE_TABLES = ['presentations', 'lyrics', 'slides', 'mediaAssets', 'overlays', 'stages'] as const;
type LiveTable = (typeof LIVE_TABLES)[number];

const TABLE_NAMES: Record<LiveTable, string> = {
  presentations: 'presentation', lyrics: 'lyric', slides: 'slide', mediaAssets: 'file', overlays: 'overlay', stages: 'stage',
};

const DELETES: { [K in PersistenceWriteOperation]?: LiveTable } = {
  deletePresentation: 'presentations',
  deleteLyric: 'lyrics',
  deleteSlide: 'slides',
  deleteMediaAsset: 'mediaAssets',
  deleteOverlay: 'overlays',
  deleteStage: 'stages',
};

function liveRows(live: SessionLiveState): Record<LiveTable, ReadonlySet<Id>> {
  const present = (...ids: Array<Id | null | undefined>) => new Set(ids.filter((id): id is Id => typeof id === 'string'));
  const { slide } = live;
  return {
    presentations: present(slide?.itemRef.type === 'presentation' ? slide.itemRef.id : null),
    lyrics: present(slide?.itemRef.type === 'lyric' ? slide.itemRef.id : null),
    slides: present(slide?.slideId),
    mediaAssets: present(live.mediaAssetId, live.audio.assetId, live.video.assetId),
    overlays: present(...live.overlays.map((entry) => entry.overlayId)),
    stages: present(live.stageId),
  };
}

function refuseDeletion(table: LiveTable): never {
  throw new Error(`This ${TABLE_NAMES[table]} is live. ${SESSION_REFUSALS.removesLive}`);
}

/** An enabled schedule starts moving slides by itself as soon as what it follows is live. */
function drivesLiveOutput(schedule: PlaybackSchedule, live: SessionLiveState): boolean {
  if (!schedule.enabled) return false;
  if (schedule.kind === 'slide-timing') {
    return live.slide !== null && schedule.itemRef?.type === live.slide.itemRef.type && schedule.itemRef.id === live.slide.itemRef.id;
  }
  const assetId = mediaSyncAssetId(schedule);
  return assetId === live.audio.assetId || assetId === live.video.assetId;
}

function assertSchedules(schedules: readonly PlaybackSchedule[] | undefined, live: SessionLiveState): void {
  if (schedules?.some((schedule) => drivesLiveOutput(schedule, live))) {
    throw new Error(`This timing would change what is live. ${SESSION_REFUSALS.turnsOnLive}`);
  }
}

function withoutTimestamps({ createdAt: _createdAt, updatedAt: _updatedAt, ...schedule }: StoredPlaybackSchedule): unknown {
  return schedule;
}

const sameName = (left: string, right: string) => left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();

/**
 * Refuses an edit that would change the live output by itself, for anyone who does not
 * own the Show role. Edits to the content of something live are allowed.
 */
export async function assertLiveEditAllowed(
  live: SessionLiveState | null,
  operation: PersistenceWriteOperation,
  args: readonly unknown[],
  reader: Pick<PersistenceServiceLike, 'getItem' | 'getSnapshot'>,
): Promise<void> {
  if (!live) return;
  const rows = liveRows(live);

  const table = DELETES[operation];
  if (table) {
    if (rows[table].has(args[0] as Id)) refuseDeletion(table);
    return;
  }

  switch (operation) {
    case 'saveLyric': {
      const input = args[0] as LyricSaveInput;
      const slideId = live.slide?.slideId;
      // A slide left out of a saved lyric is deleted.
      if (slideId && input.lyricId === live.slide?.itemRef.id && !input.slides.some((slide) => slide.id === slideId)) refuseDeletion('slides');
      return;
    }
    case 'savePlaybackSchedule':
      assertSchedules([args[0] as PlaybackSchedule], live);
      return;
    case 'applyPatch': {
      const { deletes, upserts } = args[0] as SnapshotPatch;
      for (const key of LIVE_TABLES) {
        const written = new Set((upserts[key] ?? []).map((row) => row.id));
        if (deletes[key]?.some((id) => rows[key].has(id) && !written.has(id))) refuseDeletion(key);
      }
      assertSchedules(upserts.playbackSchedules, live);
      return;
    }
    case 'restoreFromSnapshot': {
      const next = args[0] as AppSnapshot;
      const current = await reader.getSnapshot();
      for (const key of LIVE_TABLES) {
        const kept = new Set(next[key].map((row) => row.id));
        if (current[key].some((row) => rows[key].has(row.id) && !kept.has(row.id))) refuseDeletion(key);
      }
      const before = new Map((current.playbackSchedules ?? []).map((schedule) => [schedule.id, withoutTimestamps(schedule)]));
      assertSchedules(next.playbackSchedules?.filter((schedule) => !isDeepStrictEqual(withoutTimestamps(schedule), before.get(schedule.id))), live);
      return;
    }
    case 'finalizeImportBundle': {
      if (!live.slide) return;
      const { itemRef } = live.slide;
      const replaced = new Set((args[1] as BundleImportInput).decisions.filter(({ action }) => action === 'replace').map(({ key }) => key));
      const items = (args[0] as BundleManifest).items.filter((item) => item.type === itemRef.type && replaced.has(`${item.type}:${item.id}`));
      if (items.length === 0) return;
      // An import finds what it replaces by name, and replacing an item replaces its slides.
      const item = await reader.getItem({ ref: itemRef }).catch(() => null);
      if (item && items.some(({ title }) => sameName(title, item.title))) refuseDeletion(itemRef.type === 'lyric' ? 'lyrics' : 'presentations');
      return;
    }
    default:
  }
}
