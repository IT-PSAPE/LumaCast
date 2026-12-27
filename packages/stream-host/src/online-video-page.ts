/** Marks the video being shown. `ONLINE_VIDEO_CSS` lays the marked one over the whole page. */
const MARK = 'data-lumacast-video';

/**
 * The video is raised to the top layer (as a popover), where nothing in the page can clip, move or cover it, so it only
 * has to be given the page's size. It is inserted as a user style: those win over the page's own.
 */
export const ONLINE_VIDEO_CSS = `
html, body { overflow: hidden !important; }
video[${MARK}] {
  position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important;
  min-width: 0 !important; min-height: 0 !important; max-width: none !important; max-height: none !important;
  margin: 0 !important; padding: 0 !important; border: 0 !important; background: #000 !important;
  object-fit: contain !important; object-position: center !important;
  display: block !important; visibility: visible !important; opacity: 1 !important;
  transform: none !important; filter: none !important; clip-path: none !important;
}
video[${MARK}]::backdrop { display: block !important; opacity: 1 !important; background: #000 !important; }
`;

export interface OnlineVideoWant {
  playing: boolean;
  loop: boolean;
  /** Where playback begins, in seconds. */
  start: number;
  /** A position to go to now. `Infinity` is a live stream's newest picture. */
  seek?: number;
}

export interface OnlineVideoReading {
  /** False until the video has a picture. */
  ready: boolean;
  /** The platform is playing its own advert, which cannot be moved through. */
  advert: boolean;
  ended: boolean;
  currentTime: number;
  /** `Infinity` for a live stream. */
  duration: number;
  width: number;
  height: number;
}

interface PageMemory { video: HTMLVideoElement | null; primed: boolean; ended: boolean; advert: boolean }

/**
 * Runs inside the video's page, again and again: finds its video, brings it to the front, makes it do what is wanted
 * and says what it is doing. It is sent there as text, so it must not use anything from outside its own body.
 */
export function driveOnlineVideo(want: OnlineVideoWant, mark: string): OnlineVideoReading | null {
  const page = globalThis as unknown as { lumacastVideo?: PageMemory };
  const memory = page.lumacastVideo ??= { video: null, primed: false, ended: false, advert: false };
  if (!memory.video?.isConnected || memory.video.readyState === 0) {
    const area = (video: HTMLVideoElement) => { const { width, height } = video.getBoundingClientRect(); return width * height; };
    const found = [...document.querySelectorAll('video')]
      .sort((left, right) => Number(right.readyState > 0) - Number(left.readyState > 0) || area(right) - area(left))[0] ?? null;
    if (found !== memory.video) {
      memory.video?.removeAttribute(mark);
      memory.video?.removeAttribute('popover');
      memory.video = found;
      memory.primed = false;
      memory.ended = false;
      // Some players start again by themselves, so the end is noted when it happens.
      found?.addEventListener('ended', () => { if (memory.video === found && !memory.advert) memory.ended = true; });
    }
  }
  const video = memory.video;
  if (!video) return null;

  // YouTube gives a live stream a length, but marks its time display.
  const live = video.duration >= 1e9 || document.querySelector('.ytp-live') !== null;
  memory.advert = document.querySelector('.ad-showing') !== null;
  if (!video.hasAttribute(mark)) video.setAttribute(mark, '');
  if (video.controls) video.controls = false;
  if (video.muted) video.muted = false;
  if (video.volume === 0) video.volume = 1;
  video.loop = want.loop && !live;
  try {
    if (!video.matches(':popover-open')) { video.popover = 'manual'; video.showPopover(); }
  } catch { /* The style alone still fills the page. */ }

  const play = () => { void video.play().catch(() => undefined); };
  const reading = (): OnlineVideoReading => ({
    ready: memory.primed,
    advert: memory.advert,
    ended: memory.ended,
    currentTime: video.currentTime,
    duration: memory.advert ? 0 : live ? Infinity : Number.isFinite(video.duration) ? video.duration : 0,
    width: video.videoWidth,
    height: video.videoHeight,
  });

  if (!memory.primed) {
    // Players load nothing before playback starts, so it has to start even to show a still picture.
    if (video.readyState < 2 || video.videoWidth === 0) {
      if (video.paused) play();
      return reading();
    }
    memory.primed = true;
    // Take back what was played until now.
    if (!want.playing && !live && !memory.advert && want.seek === undefined) video.currentTime = want.start;
  }
  if (want.seek !== undefined && !memory.advert) {
    memory.ended = false;
    const { seekable } = video;
    const newest = seekable.length > 0 ? seekable.end(seekable.length - 1) : video.currentTime;
    if (!live) video.currentTime = Math.min(want.seek, video.duration || want.seek);
    else if (newest - video.currentTime > 5) video.currentTime = newest;
  }
  if (want.playing && !memory.ended) { if (video.paused) play(); }
  else if (!video.paused) video.pause();
  return reading();
}

export function onlineVideoScript(want: OnlineVideoWant): string {
  const seek = want.seek === undefined ? '' : `, seek: ${want.seek === Infinity ? 'Infinity' : Number(want.seek)}`;
  return `(${driveOnlineVideo.toString()})({ playing: ${want.playing}, loop: ${want.loop}, start: ${Number(want.start)}${seek} }, ${JSON.stringify(MARK)})`;
}
