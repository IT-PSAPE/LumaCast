// The single clock driving `playback.timeMs`. One instance is mounted
// (inside `AudioElement`) for the whole app; every other control (transport
// buttons, the ruler, the lyric track) only ever reads `playback` state or
// calls `seek`/`play`/`pause`/`stepFrames` — never touches `audio.currentTime`
// or `requestAnimationFrame` directly.
import { useEffect, useRef, useState } from 'react';
import { frameDurationMs } from '../../../shared/cue-model';
import { useChordStore } from '../../store';
import { timelineEndMs } from '../../utils/timeline-end';

/**
 * True only while the element has an audio source that actually loaded. The
 * `<audio>` element is always mounted, so its mere existence says nothing: with
 * no source, or one that failed to load (moved/deleted file), `currentTime`
 * never advances and the wall clock must drive the playhead instead.
 */
function useAudioPlayable(audioElement: HTMLAudioElement | null, audioUrl: string | null): HTMLAudioElement | null {
  const [playable, setPlayable] = useState(false);
  useEffect(() => {
    if (!audioElement || !audioUrl) {
      setPlayable(false);
      return;
    }
    const update = () => setPlayable(!audioElement.error && audioElement.readyState >= 1);
    const fail = () => setPlayable(false);
    update();
    audioElement.addEventListener('loadedmetadata', update);
    audioElement.addEventListener('canplay', update);
    audioElement.addEventListener('error', fail);
    audioElement.addEventListener('emptied', fail);
    return () => {
      audioElement.removeEventListener('loadedmetadata', update);
      audioElement.removeEventListener('canplay', update);
      audioElement.removeEventListener('error', fail);
      audioElement.removeEventListener('emptied', fail);
    };
  }, [audioElement, audioUrl]);
  return audioElement && audioUrl && playable ? audioElement : null;
}

export function usePlaybackClock(mountedAudioElement: HTMLAudioElement | null): void {
  const playing = useChordStore((state) => state.playback.playing);
  const timeMs = useChordStore((state) => state.playback.timeMs);
  const audioUrl = useChordStore((state) => state.media.audioUrl);
  const audioElement = useAudioPlayable(mountedAudioElement, audioUrl);

  // performance.now()-based clock, used whenever no playable audio is loaded.
  const clockOffsetMsRef = useRef(0);
  const clockStartRef = useRef(0);
  // The last timeMs this hook itself wrote via `tick`, so an external seek
  // (the ruler, a keyboard shortcut, tap-to-mark, ...) can be told apart from
  // our own per-frame progress and force a resync instead of being ignored.
  const lastTickMsRef = useRef(timeMs);
  const frameIdRef = useRef<number | null>(null);

  // Drive `audio.play()` / `audio.pause()` from `playback.playing`.
  useEffect(() => {
    if (!audioElement) return;
    if (playing) {
      void audioElement.play().catch(() => {
        // Autoplay can be rejected before the first user gesture; the user
        // pressing play again after interacting with the page will retry.
      });
    } else {
      audioElement.pause();
    }
  }, [playing, audioElement]);

  // Resync on an external seek: `timeMs` moved by more than one frame since
  // the last value this hook itself produced.
  useEffect(() => {
    const state = useChordStore.getState();
    const frameMs = frameDurationMs(state.document.project.composition.fps);
    const isExternalSeek = Math.abs(timeMs - lastTickMsRef.current) > frameMs;
    if (isExternalSeek) {
      if (audioElement && Math.abs(audioElement.currentTime * 1000 - timeMs) > frameMs) {
        audioElement.currentTime = timeMs / 1000;
      }
      clockOffsetMsRef.current = timeMs;
      clockStartRef.current = performance.now();
    }
    lastTickMsRef.current = timeMs;
  }, [timeMs, audioElement]);

  // The per-frame loop, only while playing.
  useEffect(() => {
    if (!playing) return;

    if (!audioElement) {
      clockOffsetMsRef.current = useChordStore.getState().playback.timeMs;
      clockStartRef.current = performance.now();
    }

    function step() {
      const state = useChordStore.getState();
      const endMs = timelineEndMs(state.document.project);
      const rawMs = audioElement
        ? audioElement.currentTime * 1000
        : clockOffsetMsRef.current + (performance.now() - clockStartRef.current);

      if (rawMs >= endMs) {
        if (state.playback.loop) {
          if (audioElement) audioElement.currentTime = 0;
          clockOffsetMsRef.current = 0;
          clockStartRef.current = performance.now();
          lastTickMsRef.current = 0;
          state.tick(0);
          frameIdRef.current = requestAnimationFrame(step);
          return;
        }
        lastTickMsRef.current = endMs;
        state.tick(endMs);
        state.pause();
        frameIdRef.current = null;
        return;
      }

      lastTickMsRef.current = rawMs;
      state.tick(rawMs);
      frameIdRef.current = requestAnimationFrame(step);
    }

    frameIdRef.current = requestAnimationFrame(step);
    return () => {
      if (frameIdRef.current != null) cancelAnimationFrame(frameIdRef.current);
      frameIdRef.current = null;
    };
  }, [playing, audioElement]);
}
