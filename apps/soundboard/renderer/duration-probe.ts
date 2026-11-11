import { soundUrl } from "../shared/desktop-api";
import type { DurationProbe } from "./sound-ports";

// Every tile shows its duration and enables its range slider on first render,
// but a library of many sounds must not hold a media element per tile. A probe
// opens one `preload="metadata"` element, reads the duration, and releases it
// (src cleared, load() to drop the network resource) before settling. Probes
// share a small pool so a large board does not open every file at once.
const MAX_CONCURRENT_PROBES = 3;
const PROBE_TIMEOUT_MS = 15_000;

let active = 0;
const waiting: Array<() => void> = [];

function acquireSlot(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const grant = () => { active++; resolve(releaseSlot); };
    if (signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    if (active < MAX_CONCURRENT_PROBES) { grant(); return; }
    const entry = () => { signal.removeEventListener("abort", onAbort); grant(); };
    const onAbort = () => {
      const index = waiting.indexOf(entry);
      if (index >= 0) waiting.splice(index, 1);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    waiting.push(entry);
  });
}

function releaseSlot() {
  active--;
  waiting.shift()?.();
}

export const browserDurationProbe: DurationProbe = async (sound, signal) => {
  const release = await acquireSlot(signal);
  const audio = new Audio();
  audio.preload = "metadata";
  try {
    return await new Promise<number>((resolve, reject) => {
      const cleanup = () => {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        audio.removeEventListener("loadedmetadata", onMetadata);
        audio.removeEventListener("error", onError);
      };
      const onMetadata = () => { cleanup(); resolve(Number.isFinite(audio.duration) ? audio.duration : 0); };
      const onError = () => { cleanup(); reject(new Error("This audio file couldn’t be loaded.")); };
      const onAbort = () => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
      const timer = window.setTimeout(onError, PROBE_TIMEOUT_MS);
      audio.addEventListener("loadedmetadata", onMetadata);
      audio.addEventListener("error", onError);
      signal.addEventListener("abort", onAbort, { once: true });
      audio.src = soundUrl(sound.id);
    });
  } finally {
    audio.removeAttribute("src");
    audio.load();
    release();
  }
};
