const known = new WeakMap<MediaStreamTrack, number>();

/** The rate a producer says its generated track has. The track itself reports one measured from arrivals, which wanders. */
export function setTrackFrameRate(track: MediaStreamTrack, frameRate: number): void {
  if (frameRate > 0) known.set(track, frameRate);
}

/** Undefined for a generated track whose producer has not said. */
export function trackFrameRate(track: MediaStreamTrack): number | undefined {
  return known.get(track) ?? ('writable' in track ? undefined : track.getSettings?.().frameRate);
}
