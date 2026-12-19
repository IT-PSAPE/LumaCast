const MAX_MEDIA_TIME_SECONDS = 1e9;
const MAX_WALL_CLOCK_MS = Number.MAX_SAFE_INTEGER;
const MIN_PLAYBACK_RATE = 0.0625;
const MAX_PLAYBACK_RATE = 16;

/** Structural clock data accepted from an app's own media session. */
export interface MediaClockProjectionInput {
  currentTime: number;
  playing: boolean;
  ended?: boolean;
  loop: boolean;
  playbackRate: number;
  observedAtMs: number;
}

function finiteBounded(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

function validClock(clock: MediaClockProjectionInput): boolean {
  return clock !== null && typeof clock === 'object' && !Array.isArray(clock)
    && finiteBounded(clock.currentTime, 0, MAX_MEDIA_TIME_SECONDS)
    && typeof clock.playing === 'boolean'
    && (clock.ended === undefined || typeof clock.ended === 'boolean')
    && typeof clock.loop === 'boolean'
    && finiteBounded(clock.playbackRate, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE)
    && finiteBounded(clock.observedAtMs, 0, MAX_WALL_CLOCK_MS);
}

/** Project a media sample to `nowMs`; return null for malformed clock values. */
export function projectMediaClockTime(
  clock: MediaClockProjectionInput,
  nowMs: number,
  duration: number,
): number | null {
  if (!validClock(clock) || !finiteBounded(nowMs, 0, MAX_WALL_CLOCK_MS)) return null;

  const elapsedMs = clock.playing && !clock.ended
    ? Math.max(0, nowMs - clock.observedAtMs)
    : 0;
  const elapsedSeconds = elapsedMs / 1000;
  const boundedDuration = finiteBounded(duration, Number.MIN_VALUE, MAX_MEDIA_TIME_SECONDS) ? duration : null;

  if (clock.loop && boundedDuration !== null) {
    const periodSeconds = boundedDuration / clock.playbackRate;
    if (!Number.isFinite(periodSeconds) || periodSeconds <= 0) return null;
    const start = clock.currentTime % boundedDuration;
    // Reduce elapsed time by the input-time loop period before multiplying by
    // rate. This remains finite for old cached samples and fractional rates.
    const elapsedWithinPeriod = elapsedSeconds % periodSeconds;
    const phaseAdvance = elapsedWithinPeriod * clock.playbackRate;
    const projected = (start + phaseAdvance) % boundedDuration;
    return finiteBounded(projected, 0, MAX_MEDIA_TIME_SECONDS) ? projected : null;
  }

  const projected = clock.currentTime + elapsedSeconds * clock.playbackRate;
  if (!Number.isFinite(projected)) return null;
  const upperBound = boundedDuration === null
    ? MAX_MEDIA_TIME_SECONDS
    : Math.min(MAX_MEDIA_TIME_SECONDS, boundedDuration);
  return Math.max(0, Math.min(projected, upperBound));
}

/** Use direct media-time distance, or circular phase distance for known loops. */
export function shouldSeekMediaClock(
  currentTime: number,
  targetTime: number,
  playing: boolean,
  loopDuration?: number,
): boolean {
  if (!finiteBounded(currentTime, 0, MAX_MEDIA_TIME_SECONDS)
      || !finiteBounded(targetTime, 0, MAX_MEDIA_TIME_SECONDS)
      || typeof playing !== 'boolean') return false;

  let distance = Math.abs(currentTime - targetTime);
  const duration = loopDuration;
  if (playing && duration !== undefined && finiteBounded(duration, Number.MIN_VALUE, MAX_MEDIA_TIME_SECONDS)) {
    const currentPhase = currentTime % duration;
    const targetPhase = targetTime % duration;
    const phaseDistance = Math.abs(currentPhase - targetPhase);
    distance = Math.min(phaseDistance, duration - phaseDistance);
  }

  return distance > (playing ? 0.08 : 0.001);
}
