import type { StreamOutputSettings } from './desktop-api';

type YouTubeResolution = '240p' | '360p' | '480p' | '720p' | '1080p' | '1440p' | '2160p';

/** YouTube accepts 60fps ingest at 720p and above. */
export function youtubeStreamProfile(settings: Pick<StreamOutputSettings, 'height' | 'frameRate'>, boundFrameRate?: string): {
  frameRate: number;
  resolution: YouTubeResolution;
  cdnFrameRate: '30fps' | '60fps';
} {
  const resolution = settings.height >= 2160 ? '2160p' : settings.height >= 1440 ? '1440p'
    : settings.height >= 1080 ? '1080p' : settings.height >= 720 ? '720p'
      : settings.height >= 480 ? '480p' : settings.height >= 360 ? '360p' : '240p';
  const limit = settings.height >= 720 && boundFrameRate !== '30fps' ? 60 : 30;
  const frameRate = Math.min(settings.frameRate, limit);
  return { frameRate, resolution, cdnFrameRate: frameRate > 30 ? '60fps' : '30fps' };
}

/** YouTube recommends a two second keyframe interval and allows at most four. */
const MAX_KEYFRAME_SECONDS = 4;

export function youtubeStreamSettings(settings: StreamOutputSettings, boundFrameRate?: string): StreamOutputSettings {
  return { ...settings, frameRate: youtubeStreamProfile(settings, boundFrameRate).frameRate, keyframeIntervalSeconds: Math.min(settings.keyframeIntervalSeconds, MAX_KEYFRAME_SECONDS) };
}
