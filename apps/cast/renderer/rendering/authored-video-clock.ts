import type { NdiGpuAuthoredVideoClock } from '@lumacast/protocol';

const MAX_MEDIA_TIME_SECONDS = 1e9;

/** Predicts a Program playhead at the receiving renderer's wall-clock time. */
export function resolveAuthoredVideoClockTarget(
  clock: Pick<NdiGpuAuthoredVideoClock, 'currentTime' | 'playing' | 'ended' | 'loop' | 'playbackRate' | 'observedAtMs'>,
  nowMs: number,
  duration: number,
): number {
  const elapsedSeconds = clock.playing && !clock.ended && Number.isFinite(nowMs)
    ? Math.max(0, nowMs - clock.observedAtMs) / 1000
    : 0;

  if (Number.isFinite(duration) && duration > 0) {
    if (clock.loop) {
      const start = clock.currentTime % duration;
      const elapsed = (elapsedSeconds * clock.playbackRate) % duration;
      return (start + elapsed) % duration;
    }
    return Math.min(MAX_MEDIA_TIME_SECONDS, duration, clock.currentTime + elapsedSeconds * clock.playbackRate);
  }

  return Math.min(MAX_MEDIA_TIME_SECONDS, clock.currentTime + elapsedSeconds * clock.playbackRate);
}

/** Match the existing layer-video sync tolerance. */
export function shouldSeekAuthoredVideoClock(currentTime: number, target: number, playing: boolean, loopDuration?: number): boolean {
  let distance = Math.abs(currentTime - target);
  const duration = loopDuration;
  if (playing && duration !== undefined && Number.isFinite(duration) && duration > 0) {
    const normalize = (time: number) => ((time % duration) + duration) % duration;
    const phaseDistance = Math.abs(normalize(currentTime) - normalize(target));
    distance = Math.min(phaseDistance, duration - phaseDistance);
  }
  return distance > (playing ? 0.08 : 0.001);
}
