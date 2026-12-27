/**
 * Seconds past the failed spot at which each try starts. The first is the spot itself, as a decoder or a read can fail
 * just once. A player starts reading at the key frame before, often up to ten seconds back, so it takes some to get clear.
 */
const TRY_OFFSETS = [0, 1, 2, 4, 6, 8, 10, 13, 20];
/** Playing this long after a try means it got past the trouble. */
const PASSED_AFTER_SECONDS = 2;
const END_PICTURE_SECONDS = 2;
/** Scrubbing over a damaged spot fails again and again, but a file that fails this often cannot be used. */
const MAX_TRIES = 20;
const MAX_TRIES_WITHIN_MS = 5_000;

const resuming = new WeakSet<HTMLMediaElement>();

/** Whether the element is loading its file again to carry on, not to start over. */
export function isVideoResuming(element: HTMLMediaElement): boolean {
  return resuming.has(element);
}

export interface VideoRecovery {
  /** Loads the video again, at or just after the spot where it failed. False when that has not helped. */
  resume(): boolean;
  dispose(): void;
}

/**
 * Keeps a video going after an error in the middle of it, such as a damaged spot in the file or a lost decoder. The
 * browser ends playback for good there: neither a seek nor `play()` brings it back, only loading the file again.
 */
export function createVideoRecovery(video: HTMLVideoElement): VideoRecovery {
  let failedAt: number | null = null;
  let nextTry = 0;
  /** Where the last try started, until it has got past the trouble. */
  let startedAt: number | null = null;
  let recentTries: number[] = [];

  function handleLoaded() { resuming.delete(video); }
  function handleProgress() {
    if (startedAt !== null && video.currentTime >= startedAt + PASSED_AFTER_SECONDS) startedAt = null;
  }
  video.addEventListener('loadeddata', handleLoaded);
  video.addEventListener('timeupdate', handleProgress);

  return {
    resume() {
      const position = video.currentTime;
      const { playbackRate, duration } = video;
      const wasPlaying = !video.paused;
      const now = performance.now();
      recentTries = recentTries.filter((time) => now - time < MAX_TRIES_WITHIN_MS);

      const lastTryFailed = startedAt !== null && position > startedAt - 0.5 && position < startedAt + PASSED_AFTER_SECONDS;
      if (failedAt === null || (!lastTryFailed && Math.abs(position - failedAt) > 1)) {
        failedAt = position;
        nextTry = 0;
      } else if (!lastTryFailed) {
        // A loop or a seek came back to the same spot. Begin with the try that got past it.
        nextTry = Math.max(0, nextTry - 1);
      }
      const offset = TRY_OFFSETS[nextTry];
      // When none of the rest can be read, that is the end. Without a loop it stays on a picture from just before.
      const isPastEnd = offset !== undefined && failedAt + offset >= duration;
      const endPicture = isPastEnd && !video.loop ? failedAt - END_PICTURE_SECONDS : null;
      if (offset === undefined || recentTries.length >= MAX_TRIES || (endPicture !== null && endPicture < 0)) {
        failedAt = startedAt = null;
        recentTries = [];
        resuming.delete(video);
        return false;
      }
      nextTry += 1;
      recentTries.push(now);
      startedAt = endPicture ?? (isPastEnd ? 0 : failedAt + offset);

      resuming.add(video);
      video.load();
      video.playbackRate = playbackRate;
      video.currentTime = startedAt;
      if (!wasPlaying) return true;
      if (endPicture !== null) video.dispatchEvent(new Event('ended'));
      else void video.play().catch(() => undefined);
      return true;
    },
    dispose() {
      resuming.delete(video);
      video.removeEventListener('loadeddata', handleLoaded);
      video.removeEventListener('timeupdate', handleProgress);
    },
  };
}

const LENGTH_TIMEOUT_MS = 2_000;

/**
 * Browsers leave the length out of the videos they record, and nobody can scrub such a file. Going to its end makes the
 * player find it. Calls back once the video is at its start again.
 */
export function findVideoLength(video: HTMLVideoElement, done: () => void): () => void {
  let returning = false;
  function handleSeeked() {
    if (returning) {
      stop();
      done();
    } else if (video.duration === Infinity) {
      // Somebody else moved it meanwhile.
      video.currentTime = Number.MAX_SAFE_INTEGER;
    } else goBack();
  }
  function goBack() {
    returning = true;
    video.currentTime = 0;
  }
  function stop() {
    window.clearTimeout(timer);
    video.removeEventListener('seeked', handleSeeked);
  }
  // A very long recording takes too long to read through. It plays without a length then.
  const timer = window.setTimeout(() => { if (!returning) goBack(); }, LENGTH_TIMEOUT_MS);
  video.addEventListener('seeked', handleSeeked);
  video.pause();
  video.currentTime = Number.MAX_SAFE_INTEGER;
  return stop;
}
