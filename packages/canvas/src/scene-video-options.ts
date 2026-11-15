import type { VideoElementPayload } from '@lumacast/composition';

/** Defaults for an authored video element, before the surface applies its audio and autoplay rules. */
export function authoredVideoOptions(payload: VideoElementPayload | null) {
  return {
    autoplay: payload?.autoplay ?? false,
    loop: payload?.loop ?? false,
    muted: payload?.muted ?? false,
    playbackRate: payload?.playbackRate ?? 1,
  };
}

export const BACKGROUND_VIDEO_OPTIONS = { autoplay: true, loop: true, muted: true, playbackRate: 1 } as const;
