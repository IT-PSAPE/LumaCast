/**
 * Seconds from one try to the next while none gets past the trouble. The first is the spot itself, as a decoder or a
 * read can fail just once. A player starts reading at the key frame before, often up to ten seconds back, so it takes
 * some to get clear. After these, each step is a quarter longer than the last.
 */
const STEPS = [0, 1, 1, 1, 1, 2, 2, 2, 3];
const STEP_GROWTH = 1.25;
/** Tries after which a file without a known length is given up. It has no end to stop at. */
const MAX_STEPS = 40;
/** A try that played this long got past the trouble, and the next error is another one. */
const PASSED_AFTER_SECONDS = 0.5;
const END_PICTURE_SECONDS = 2;
/** An unreadable end this short is taken as the end at once on the next round. */
const SHORT_END_SECONDS = 10;
/** Something may keep putting it back on the same spot. One that fails this often without playing cannot be used. */
const MAX_RETURNS = 20;
const RETURNS_WITHIN_MS = 5_000;

const resuming = new WeakSet<HTMLMediaElement>();

/** Whether the element is loading its file again to carry on, not to start over. */
export function isMediaResuming(element: HTMLMediaElement): boolean {
  return resuming.has(element);
}

export interface MediaRecovery {
  /** Loads the file again, at or just after the spot where it failed. False when that is no use. */
  resume(): boolean;
  dispose(): void;
}

function stepSeconds(step: number): number {
  return STEPS[step] ?? STEPS.at(-1)! * STEP_GROWTH ** (step - STEPS.length + 1);
}

/**
 * Keeps a video or a sound file going after an error in the middle of it, such as a damaged spot in the file or a lost
 * decoder. The browser ends playback for good there: neither a seek nor `play()` brings it back, only loading the file
 * again.
 *
 * Each damaged spot is passed on its own, however many there are. Only a file that plays nowhere from its start to its
 * end is given up. `onSkip` hears of what had to be left out.
 */
export function createMediaRecovery(media: HTMLMediaElement, onSkip?: () => void): MediaRecovery {
  let failedAt = 0;
  let step = 0;
  /** Where the last try started, until it has got past the trouble. */
  let startedAt: number | null = null;
  /** How far back it has looked for a last picture, once the rest could not be read. */
  let endPictureSeconds = 0;
  /** Spots that had to be skipped, with where it went on, so that a loop does so at once. */
  let spots: Array<{ at: number; past: number }> = [];
  let returns: Array<{ at: number; time: number }> = [];
  /** Chromium has already paused it when it reports the error, but only a real pause is announced. */
  let playing = !media.paused;

  function remember(past: number) {
    const others = spots.filter(({ at }) => Math.abs(at - failedAt) > 1);
    const isNew = others.length === spots.length;
    spots = [...others, { at: failedAt, past }];
    if (isNew) onSkip?.();
  }
  function pass() {
    if (step > 0 && startedAt !== null) remember(startedAt);
    startedAt = null;
    returns = [];
  }
  function handlePlay() { playing = true; }
  function handleStop() { playing = false; }
  function handleLoaded() { resuming.delete(media); }
  function handleProgress() {
    if (startedAt !== null && !media.seeking && media.currentTime > startedAt + PASSED_AFTER_SECONDS) pass();
  }
  media.addEventListener('loadeddata', handleLoaded);
  media.addEventListener('timeupdate', handleProgress);
  media.addEventListener('play', handlePlay);
  media.addEventListener('pause', handleStop);
  media.addEventListener('ended', handleStop);

  function giveUp(): false {
    startedAt = null;
    step = 0;
    spots = [];
    returns = [];
    resuming.delete(media);
    return false;
  }

  return {
    resume() {
      const position = media.currentTime;
      const { duration, playbackRate } = media;
      if (startedAt !== null && position > startedAt + PASSED_AFTER_SECONDS) pass();
      // Somebody may also have moved it back, which says nothing about where it was.
      const isSameTrouble = startedAt !== null && position > startedAt - PASSED_AFTER_SECONDS;

      let start: number;
      if (isSameTrouble && endPictureSeconds > 0 && !playing) {
        if (startedAt === 0) return giveUp();
        endPictureSeconds *= 2;
        start = Math.max(0, failedAt - endPictureSeconds);
      } else {
        endPictureSeconds = 0;
        if (isSameTrouble) {
          step += 1;
          start = startedAt! + stepSeconds(step);
        } else {
          const now = performance.now();
          // Only those to this spot: dragging the scrubber through a damaged part fails somewhere else each time.
          returns = [...returns.filter(({ at, time }) => now - time < RETURNS_WITHIN_MS && Math.abs(at - position) < PASSED_AFTER_SECONDS), { at: position, time: now }];
          if (returns.length > MAX_RETURNS) return giveUp();
          const known = spots.find(({ at }) => Math.abs(at - position) <= 1);
          failedAt = position;
          step = known ? 1 : 0;
          start = known?.past ?? position;
        }
        if (step >= (Number.isNaN(duration) ? STEPS.length : MAX_STEPS)) return giveUp();
        if (start >= duration) {
          // None of the rest can be read, so that is the end. Without a loop it stays on a picture from just before.
          if (failedAt < (media.loop ? PASSED_AFTER_SECONDS : END_PICTURE_SECONDS)) return giveUp();
          if (duration - failedAt < SHORT_END_SECONDS) remember(duration);
          else onSkip?.();
          step = 0;
          if (media.loop) failedAt = start = 0;
          else {
            endPictureSeconds = END_PICTURE_SECONDS;
            start = failedAt - endPictureSeconds;
          }
        }
      }

      startedAt = start;
      resuming.add(media);
      if (endPictureSeconds > 0 && playing) media.dispatchEvent(new Event('ended'));
      media.load();
      media.playbackRate = playbackRate;
      media.currentTime = start;
      // In the same moment, so that a pause from now on is one that the element knows of.
      if (playing) void media.play().catch(() => undefined);
      return true;
    },
    dispose() {
      resuming.delete(media);
      media.removeEventListener('loadeddata', handleLoaded);
      media.removeEventListener('timeupdate', handleProgress);
      media.removeEventListener('play', handlePlay);
      media.removeEventListener('pause', handleStop);
      media.removeEventListener('ended', handleStop);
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
