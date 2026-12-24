import type { CaptureCursorMode } from '@lumacast/stream-model';

/** Shared by restored captures and live tracks so Preview edits cannot change Program. */
export function desktopFrameRateForSource(sourceId: string, rates: {
  programSourceIds: ReadonlySet<string>;
  retainedSourceIds?: ReadonlySet<string>;
  outgoingSourceIds?: ReadonlySet<string>;
  programFrameRate?: number;
  outgoingFrameRate?: number;
  draftFrameRate?: number;
  /** The rate of a local display showing Program. It can be faster than the one chosen for streams and recordings. */
  displayFrameRate?: number;
}): number {
  const onAirRates = [
    ...(rates.programSourceIds.has(sourceId) && rates.programFrameRate !== undefined ? [rates.programFrameRate] : []),
    ...(rates.outgoingSourceIds?.has(sourceId) && rates.outgoingFrameRate !== undefined ? [rates.outgoingFrameRate] : []),
  ];
  if (onAirRates.length) return Math.max(...onAirRates, rates.displayFrameRate ?? 0);
  const onAir = rates.programSourceIds.has(sourceId) || rates.retainedSourceIds?.has(sourceId);
  return (onAir ? rates.programFrameRate ?? rates.draftFrameRate : rates.draftFrameRate ?? rates.programFrameRate) ?? 30;
}

export function desktopVideoConstraints(frameRate: number, cursor: CaptureCursorMode, minimum?: number): MediaTrackConstraints {
  return { frameRate: { ideal: frameRate, max: frameRate, ...(minimum === undefined ? {} : { min: minimum }) }, cursor } as MediaTrackConstraints;
}

/** Prefer the requested rate, allowing fractional rates and lower-rate displays. */
export function desktopFrameRateMinimums(frameRate: number): Array<number | undefined> {
  return frameRate > 60
    ? [frameRate, Math.round(frameRate * 0.999 * 1000) / 1000, 60, 59.94, undefined]
    : frameRate >= 30 ? [frameRate, Math.round(frameRate * 0.999 * 1000) / 1000, undefined] : [undefined];
}

export function isFrameRateConstraintError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'OverconstrainedError'
    && (!('constraint' in error) || !error.constraint || ['frameRate', 'minFrameRate', 'maxFrameRate'].includes(String(error.constraint)));
}

/** A display picker permits ideal constraints only. Improve a lower negotiated rate after the grant. */
export async function adjustGrantedDesktopFrameRate(stream: MediaStream, rate: number, cursor: CaptureCursorMode, isCurrent: () => boolean): Promise<void> {
  for (const track of stream.getVideoTracks()) {
    if (track.readyState !== 'live' || !isCurrent()) continue;
    const actual = track.getSettings?.().frameRate;
    if (actual !== undefined && actual >= rate * 0.999) continue;
    for (const minimum of desktopFrameRateMinimums(rate)) {
      if (track.readyState !== 'live' || !isCurrent()) break;
      try {
        await track.applyConstraints(desktopVideoConstraints(rate, cursor, minimum));
        const negotiated = track.getSettings?.().frameRate;
        if (minimum !== undefined && negotiated !== undefined && negotiated < minimum * 0.999) continue;
        break;
      } catch (error) {
        // The granted track is still useful if the platform cannot change its rate.
        if (minimum === undefined || !isFrameRateConstraintError(error)) break;
      }
    }
  }
}

const requestedRates = new WeakMap<MediaStreamTrack, { rate: number; cursor: CaptureCursorMode }>();

/** Records the request, including a negotiated fallback, before the track is attached. */
export function rememberDesktopFrameRate(stream: MediaStream, rate: number, cursor: CaptureCursorMode): MediaStream {
  for (const track of stream.getVideoTracks()) requestedRates.set(track, { rate, cursor });
  return stream;
}

/** Serializes changes per track and discards superseded requests. */
export function createDesktopFrameRateController() {
  const tracks = new WeakMap<MediaStreamTrack, { rate: number; cursor: CaptureCursorMode; pending: Promise<void> }>();
  return (track: MediaStreamTrack, rate: number, cursor: CaptureCursorMode, isCurrent: () => boolean, onError: (error: unknown) => void, preserveCurrent = false) => {
    let previous = tracks.get(track);
    if (!previous) {
      const requested = requestedRates.get(track);
      if (requested) {
        previous = { ...requested, pending: Promise.resolve() };
        tracks.set(track, previous);
      }
    }
    if (previous && preserveCurrent) return previous.pending;
    if (previous?.rate === rate && previous.cursor === cursor) return previous.pending;
    const state = { rate, cursor, pending: Promise.resolve() };
    state.pending = (previous?.pending ?? Promise.resolve()).then(async () => {
      if (tracks.get(track) !== state || track.readyState !== 'live' || !isCurrent()) return;
      for (const minimum of desktopFrameRateMinimums(rate)) {
        if (tracks.get(track) !== state || track.readyState !== 'live' || !isCurrent()) return;
        try {
          await track.applyConstraints(desktopVideoConstraints(rate, cursor, minimum));
          return;
        } catch (error) {
          if (minimum !== undefined && isFrameRateConstraintError(error)) continue;
          // Keep an existing capture alive if the platform cannot adjust it.
          if (previous && tracks.get(track) === state && track.readyState === 'live' && isCurrent()) onError(error);
          return;
        }
      }
    });
    tracks.set(track, state);
    return state.pending;
  };
}
