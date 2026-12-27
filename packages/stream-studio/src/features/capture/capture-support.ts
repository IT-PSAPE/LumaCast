import { carriesPageAudio, defaultAudioMonitoring, isPageSource, type CaptureCursorMode, type StreamProject, type StreamSource, getVisibleSourceIdsForScenes, flattenSourceNodes } from '@lumacast/stream-model';
import { DEFAULT_AUDIO_FILTERS } from '../../shared/source-factory';
import { getOriginSourceId, preferRuntimeSourceConfigOwner } from '../../source/source-runtime';

export interface SourceStatus {
  state: 'starting' | 'ready' | 'warning' | 'unavailable';
  message?: string;
}

export type DesktopRestoreReason = 'startup' | 'track-ended';

/** Raised when an async capture operation outlives the workspace that started it. */
export class CaptureOperationCancelled extends Error {
  constructor() {
    super('Capture operation belongs to an earlier workspace.');
    this.name = 'CaptureOperationCancelled';
  }
}

export function isCaptureOperationCancelled(error: unknown): boolean {
  return error instanceof CaptureOperationCancelled;
}

export function desktopRestoreConstraints(sourceId: string, frameRate: number, cursorMode: CaptureCursorMode, includeAudio: boolean, minimumFrameRate?: number): MediaStreamConstraints {
  const video = {
    mandatory: {
      chromeMediaSource: 'desktop',
      chromeMediaSourceId: sourceId,
      maxFrameRate: frameRate,
      ...(minimumFrameRate === undefined ? {} : { minFrameRate: minimumFrameRate }),
    },
    cursor: cursorMode,
  } as unknown as MediaTrackConstraints;
  const audio = includeAudio ? {
    mandatory: {
      chromeMediaSource: 'desktop',
      chromeMediaSourceId: sourceId,
      echoCancellation: false,
    },
  } as unknown as MediaTrackConstraints : false;
  return { video, audio };
}

export function hasLiveVideoTrack(stream: MediaStream): boolean {
  return stream.getVideoTracks().some((track) => track.readyState === 'live');
}

/**
 * Serialises async operations per key: each operation starts only after the
 * previous one for the same key settled (successfully or not).
 */
export function createKeyedLock() {
  const tails = new Map<string, Promise<void>>();
  return async function withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const currentLock = new Promise<void>((resolve) => { release = resolve; });
    const queuedLock = previous.catch(() => undefined).then(() => currentLock);
    tails.set(key, queuedLock);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (tails.get(key) === queuedLock) tails.delete(key);
    }
  };
}

/** The Program-committed source for a runtime id; the stable visible alias owns shared settings. */
export function committedSourceFor(
  committed: StreamProject | null | undefined,
  visibleOrigins: ReadonlySet<string> | undefined,
  runtimeId: string,
): StreamSource | undefined {
  if (!committed) return undefined;
  // Live callers pass the Program root-visible origin set. Preserve the
  // fallback for simpler callers, but compute it from the committed root so a
  // visible child under a hidden group cannot own shared mixer settings.
  const visibleOriginIds = visibleOrigins
    ?? getVisibleSourceIdsForScenes(committed.scenes, [committed.liveSceneId], getOriginSourceId);
  let owner: StreamSource | undefined;
  for (const scene of committed.scenes) {
    for (const candidate of flattenSourceNodes(scene.sources)) {
      if (candidate.id !== runtimeId || !visibleOriginIds.has(getOriginSourceId(candidate))) continue;
      owner = preferRuntimeSourceConfigOwner(owner, candidate);
    }
  }
  return owner;
}

/** Mixer settings for a runtime derived only from committed (Program) state. */
export function committedAudioSettingsFor(source: StreamSource | undefined, inProgram: boolean) {
  return {
    volume: source?.volume ?? 1,
    muted: source?.muted ?? false,
    balance: source?.balance ?? 0,
    audioFilters: source?.audioFilters ?? DEFAULT_AUDIO_FILTERS,
    audioMonitoring: source?.audioMonitoring ?? (source ? defaultAudioMonitoring(source.kind, source.mediaKind) : 'off'),
    audioTracks: source?.audioTracks ?? [1 as const],
    programActive: inProgram && (!source || !isPageSource(source) || carriesPageAudio(source)),
  };
}
