const WINDOW_MS = 1000;
const STALE_MS = WINDOW_MS * 2.5;

interface VideoCount { picture: number; decoded: boolean; pictures: number; since: number; rate?: number; ratedAt: number }

const canvases = new WeakMap<HTMLCanvasElement, Map<HTMLVideoElement, VideoCount>>();

/**
 * Note the picture just drawn from a video. Painting the same one again does not count: a composition can repaint 60
 * times a second while its video delivers 25.
 */
export function countPicture(canvas: HTMLCanvasElement, video: HTMLVideoElement, drawn: HTMLVideoElement | VideoFrame): void {
  // A frame read from the track is identified by its timestamp, and the video element by how many it has presented.
  const decoded = 'timestamp' in drawn;
  const picture = decoded ? drawn.timestamp : video.getVideoPlaybackQuality?.().totalVideoFrames;
  if (picture === undefined) return;
  const now = performance.now();
  let videos = canvases.get(canvas);
  if (!videos) canvases.set(canvas, videos = new Map());
  const count = videos.get(video);
  if (!count || now - Math.max(count.since, count.ratedAt) > STALE_MS) {
    for (const [other, { since }] of videos) if (now - since > STALE_MS) videos.delete(other);
    videos.set(video, { picture, decoded, pictures: 0, since: now, ratedAt: now });
    return;
  }
  if (decoded !== count.decoded) Object.assign(count, { picture, decoded });
  else if (picture !== count.picture) { count.picture = picture; count.pictures += 1; }
  const elapsed = now - count.since;
  if (elapsed < WINDOW_MS) return;
  Object.assign(count, { rate: count.pictures * 1000 / elapsed, ratedAt: now, since: now, pictures: 0 });
}

/** New video pictures a second in this canvas, from its fastest video. Undefined while it draws no video. */
export function readPictureRate(canvas: HTMLCanvasElement | null): number | undefined {
  const now = performance.now();
  let fastest: number | undefined;
  if (canvas) canvases.get(canvas)?.forEach(({ rate, ratedAt }) => {
    if (rate !== undefined && now - ratedAt <= STALE_MS) fastest = Math.max(fastest ?? 0, rate);
  });
  return fastest;
}
