import { useCallback, useSyncExternalStore } from 'react';
import type { OnlineVideoState } from '@lumacast/stream-model';

/**
 * What each online video is doing, by runtime source ID. It changes several times a second, so it stays outside React
 * state: only the controls that show it follow along.
 */
const playbacks = new Map<string, OnlineVideoState | 'unavailable'>();
const listeners = new Set<() => void>();

/** A null playback is a video that is still being opened. */
export function setOnlineVideoPlayback(runtimeId: string, playback: OnlineVideoState | 'unavailable' | null): void {
  if (playback) playbacks.set(runtimeId, playback);
  else if (!playbacks.delete(runtimeId)) return;
  for (const listener of listeners) listener();
}

export function isOnlineVideoUnavailable(runtimeId: string): boolean {
  return playbacks.get(runtimeId) === 'unavailable';
}

/** Null until the video can be played. */
export function onlineVideoState(runtimeId: string): OnlineVideoState | null {
  const playback = playbacks.get(runtimeId);
  return playback && playback !== 'unavailable' ? playback : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useOnlineVideoState(runtimeId: string | null): OnlineVideoState | null {
  return useSyncExternalStore(subscribe, useCallback(() => (runtimeId === null ? null : onlineVideoState(runtimeId)), [runtimeId]));
}
