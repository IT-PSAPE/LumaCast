import type { Id } from '@lumacast/kernel';
import { createId } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';

export interface SlideTimingStep { slideId: Id; durationMs: number; }
export interface MediaSlideMarker { id: Id; timeMs: number; slideId: Id | null; }
/** Independent automation records borrow content; content never owns a clock. */
export type PlaybackSchedule = {
  id: Id;
  itemRef: ItemRef | null;
  enabled: boolean;
} & (
  | { kind: 'slide-timing'; steps: SlideTimingStep[] }
  | { kind: 'audio-sync'; audioAssetId: Id; markers: MediaSlideMarker[] }
  | { kind: 'video-sync'; videoAssetId: Id; markers: MediaSlideMarker[] }
);

export type MediaSyncSchedule = Exclude<PlaybackSchedule, { kind: 'slide-timing' }>;

export function mediaSyncAssetId(schedule: MediaSyncSchedule): Id {
  return schedule.kind === 'video-sync' ? schedule.videoAssetId : schedule.audioAssetId;
}

export function mediaSyncScheduleId(kind: 'audio' | 'video', assetId: Id): Id {
  return `${kind}:${assetId}`;
}

/** Convert the media playhead in seconds to integer milliseconds. */
export function roundToMs(seconds: number): number {
  return Math.round(seconds * 1000);
}

export function createMediaSlideMarker(timeMs: number): MediaSlideMarker {
  return { id: createId(), timeMs, slideId: null };
}

/** Resolve one destination, including after seeks; never replay skipped cues. */
export function resolveMediaMarker(markers: readonly MediaSlideMarker[], timeMs: number): MediaSlideMarker | null {
  if (!Number.isFinite(timeMs) || timeMs < 0) return null;
  let match: MediaSlideMarker | null = null;
  for (const marker of markers) {
    if (marker.timeMs <= timeMs && (!match || marker.timeMs > match.timeMs)) match = marker;
  }
  return match;
}
