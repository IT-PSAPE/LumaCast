import { useCallback, useEffect, useRef, useState } from "react";
import type { Sound, SoundPlaybackSettings } from "../shared/desktop-api";
import type { AudioFactory, AudioPort, DurationProbe } from "./sound-ports";

const OUT_OF_RANGE = "The saved time range is outside this audio file.";

// This owner is independent of library object identity, settings saves and UI
// callbacks. Only a different sound ID or audio factory replaces its resource.
// The duration comes from a short-lived metadata probe on mount (released as
// soon as it reads), so the tile shows its length and enables its range editor
// on first render. The playback element is created lazily: on first play, or
// when `prepare()` is called (pointer enters or focuses the tile, a warm-up).
// A library of many sounds therefore holds no media elements until they are
// used, and each element is disposed when its tile unmounts.
export function useSoundPlayer({ sound, settings, busy, audioFactory, probeDuration }: {
  sound: Sound;
  settings: SoundPlaybackSettings;
  busy: boolean;
  audioFactory: AudioFactory;
  probeDuration: DurationProbe;
}) {
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const audio = useRef<AudioPort | null>(null);
  const alive = useRef(true);
  const playRequest = useRef(0);
  const boundaryTimer = useRef<number | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const durationRef = useRef(0);
  const toggleRequest = useRef<() => void>(() => undefined);
  const scheduleBoundaryRef = useRef<() => void>(() => undefined);
  const [playing, setPlaying] = useState(false);
  const playIntent = useRef(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");
  const [activated, setActivated] = useState(false);
  const activatedRef = useRef(false);
  const [resourceGeneration, setResourceGeneration] = useState(0);
  const suspendedForRemoval = useRef(false);
  const disposePlayback = useRef<(() => void) | null>(null);
  // A play requested before the element existed starts once metadata arrives.
  const wantsPlay = useRef(false);

  const clearBoundary = useCallback(() => {
    if (boundaryTimer.current !== null) window.clearTimeout(boundaryTimer.current);
    boundaryTimer.current = null;
  }, []);

  const validPlayback = useCallback((candidate: SoundPlaybackSettings, length = durationRef.current) => {
    if (!Number.isFinite(length) || length <= 0) return false;
    if (!Number.isFinite(candidate.startTime) || candidate.startTime < 0 || candidate.startTime >= length) return false;
    if (candidate.endTime !== null && (!Number.isFinite(candidate.endTime) || candidate.endTime <= candidate.startTime || candidate.endTime > length)) return false;
    return true;
  }, []);

  const stop = useCallback(() => {
    playRequest.current++;
    playIntent.current = false;
    clearBoundary();
    const element = audio.current;
    if (!element) return;
    element.pause();
    const start = settingsRef.current.startTime;
    element.currentTime = start;
    setCurrent(start);
    setPlaying(false);
  }, [clearBoundary, setPlaying]);

  // Block new warm-up while the confirmation is open without interrupting
  // existing playback. After confirmation the caller releases before IPC; a
  // cancelled or failed removal restores the prior warm state.
  const suspendForRemoval = useCallback(() => {
    const wasActivated = activatedRef.current;
    suspendedForRemoval.current = true;
    let released = false;
    let restored = false;
    return {
      release: () => {
        if (released || !wasActivated) return;
        released = true;
        activatedRef.current = false;
        wantsPlay.current = false;
        playIntent.current = false;
        playRequest.current++;
        clearBoundary();
        setPlaying(false);
        setActivated(false);
        setResourceGeneration((generation) => generation + 1);
        disposePlayback.current?.();
      },
      restore: () => {
        if (restored) return;
        restored = true;
        suspendedForRemoval.current = false;
        if (!released || !wasActivated) return;
        activatedRef.current = true;
        setActivated(true);
        setResourceGeneration((generation) => generation + 1);
      },
    };
  }, [clearBoundary]);

  const pause = useCallback(() => {
    playRequest.current++;
    playIntent.current = false;
    clearBoundary();
    audio.current?.pause();
    setPlaying(false);
  }, [clearBoundary, setPlaying]);

  const resetToSegmentStart = useCallback(() => {
    const element = audio.current;
    if (!element) return;
    element.currentTime = settingsRef.current.startTime;
    setCurrent(settingsRef.current.startTime);
    setPlaying(false);
  }, [setPlaying]);

  // Loops a trimmed segment (or a file that ended) from its start, once the play promise settles.
  const restartLoop = useCallback((element: AudioPort, start: number) => {
    element.currentTime = start;
    setCurrent(start);
    const request = playRequest.current;
    void element.play().then(() => {
      if (alive.current && request === playRequest.current && playIntent.current) scheduleBoundaryRef.current();
    }).catch(() => {
      if (alive.current && request === playRequest.current && playIntent.current) { playIntent.current = false; setPlaying(false); setError("This audio segment couldn’t be played."); }
    });
  }, []);

  const handleBoundary = useCallback(() => {
    const element = audio.current;
    if (!element || element.paused || !alive.current) return;
    const latest = settingsRef.current;
    const length = durationRef.current;
    const end = latest.endTime ?? length;
    if (!Number.isFinite(end) || end <= 0) return;
    if (element.currentTime < end) {
      const wait = Math.max(10, (end - element.currentTime) * 1000);
      boundaryTimer.current = window.setTimeout(handleBoundary, wait);
      return;
    }
    clearBoundary();
    if (latest.loop) { restartLoop(element, latest.startTime); return; }
    playRequest.current++;
    playIntent.current = false;
    element.pause();
    resetToSegmentStart();
  }, [clearBoundary, resetToSegmentStart, restartLoop]);

  const scheduleBoundary = useCallback(() => {
    clearBoundary();
    const element = audio.current;
    if (!element || element.paused) return;
    const latest = settingsRef.current;
    const length = durationRef.current;
    const needsManualBoundary = latest.endTime !== null || latest.startTime > 0;
    if (!needsManualBoundary || !validPlayback(latest, length)) return;
    const end = latest.endTime ?? length;
    const wait = Math.max(0, (end - element.currentTime) * 1000);
    boundaryTimer.current = window.setTimeout(handleBoundary, wait);
  }, [clearBoundary, handleBoundary, validPlayback]);
  scheduleBoundaryRef.current = scheduleBoundary;

  const togglePlay = useCallback(async () => {
    const element = audio.current;
    if (!element || busy) return;
    setError("");
    if (!element.paused) { pause(); return; }
    const latest = settingsRef.current;
    if (!validPlayback(latest)) {
      setError(durationRef.current > 0 ? OUT_OF_RANGE : "Audio duration is still loading.");
      return;
    }
    clearBoundary();
    if (element.currentTime < latest.startTime || element.currentTime >= (latest.endTime ?? durationRef.current)) {
      element.currentTime = latest.startTime;
      setCurrent(latest.startTime);
    }
    element.loop = latest.loop && latest.startTime === 0 && latest.endTime === null;
    const request = ++playRequest.current;
    playIntent.current = true;
    try {
      await element.play();
      if (!alive.current || request !== playRequest.current) return;
      setPlaying(true);
      scheduleBoundary();
    } catch (reason) {
      if (alive.current && request === playRequest.current) {
        playIntent.current = false;
        setPlaying(false);
        setError((reason as { name?: unknown } | null)?.name === "NotAllowedError" ? "Playback was blocked. Try again." : "This audio file couldn’t be played.");
      }
    }
  }, [busy, clearBoundary, setPlaying, pause, scheduleBoundary, validPlayback]);
  const prepare = useCallback(() => {
    if (suspendedForRemoval.current) return;
    activatedRef.current = true;
    setActivated(true);
  }, []);
  toggleRequest.current = () => {
    if (suspendedForRemoval.current) return;
    if (!audio.current) { wantsPlay.current = true; prepare(); return; }
    void togglePlay();
  };

  useEffect(() => {
    const controller = new AbortController();
    void probeDuration(soundRef.current, controller.signal).then((length) => {
      if (controller.signal.aborted || durationRef.current > 0) return;
      durationRef.current = length;
      setDuration(length);
      if (!validPlayback(settingsRef.current, length)) { setError(length > 0 ? OUT_OF_RANGE : "Audio duration couldn’t be read."); return; }
      if (!audio.current) setCurrent(settingsRef.current.startTime);
    }, () => {
      if (!controller.signal.aborted) setError("This audio file couldn’t be loaded.");
    });
    return () => controller.abort();
  }, [probeDuration, sound.id, validPlayback]);

  useEffect(() => {
    if (!activated) return;
    alive.current = true;
    const element = audioFactory(soundRef.current);
    audio.current = element;
    const onTime = () => {
      if (!alive.current) return;
      setCurrent(element.currentTime || 0);
      const latest = settingsRef.current;
      const end = latest.endTime ?? durationRef.current;
      if ((latest.endTime !== null || latest.startTime > 0) && element.currentTime >= end) handleBoundary();
    };
    const onMetadata = () => {
      if (!alive.current) return;
      const length = Number.isFinite(element.duration) ? element.duration : 0;
      durationRef.current = length;
      setDuration(length);
      element.loop = settingsRef.current.loop && settingsRef.current.startTime === 0 && settingsRef.current.endTime === null;
      if (!validPlayback(settingsRef.current, length)) {
        clearBoundary();
        if (!element.paused) {
          playRequest.current++;
          playIntent.current = false;
          element.pause();
        }
        wantsPlay.current = false;
        setError(length > 0 ? OUT_OF_RANGE : "Audio duration couldn’t be read.");
        return;
      }
      if (element.paused) {
        element.currentTime = settingsRef.current.startTime;
        setCurrent(settingsRef.current.startTime);
      } else scheduleBoundary();
      setError("");
      if (wantsPlay.current) { wantsPlay.current = false; toggleRequest.current(); }
    };
    const onPlay = () => { if (alive.current) { setPlaying(true); setError(""); scheduleBoundary(); } };
    const onPause = () => { clearBoundary(); if (alive.current) setPlaying(false); };
    const onEnded = () => {
      if (!alive.current || !playIntent.current) return;
      playRequest.current++;
      clearBoundary();
      const latest = settingsRef.current;
      if (latest.loop) {
        playIntent.current = true;
        restartLoop(element, latest.startTime);
      } else { playIntent.current = false; resetToSegmentStart(); }
    };
    const onError = () => { wantsPlay.current = false; playRequest.current++; playIntent.current = false; clearBoundary(); if (alive.current) { setPlaying(false); setError("This audio file couldn’t be loaded."); } };
    element.addEventListener("timeupdate", onTime);
    element.addEventListener("loadedmetadata", onMetadata);
    element.addEventListener("durationchange", onMetadata);
    element.addEventListener("play", onPlay);
    element.addEventListener("pause", onPause);
    element.addEventListener("ended", onEnded);
    element.addEventListener("error", onError);
    if (Number.isFinite(element.duration) && element.duration > 0) onMetadata();
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      alive.current = false;
      wantsPlay.current = false;
      playIntent.current = false;
      playRequest.current += 1; // a counter, not a DOM node
      clearBoundary();
      element.pause();
      element.removeEventListener("timeupdate", onTime);
      element.removeEventListener("loadedmetadata", onMetadata);
      element.removeEventListener("durationchange", onMetadata);
      element.removeEventListener("play", onPlay);
      element.removeEventListener("pause", onPause);
      element.removeEventListener("ended", onEnded);
      element.removeEventListener("error", onError);
      element.src = "";
      element.load();
      if (audio.current === element) audio.current = null;
      if (disposePlayback.current === dispose) disposePlayback.current = null;
    };
    disposePlayback.current = dispose;
    return dispose;
  }, [activated, audioFactory, clearBoundary, handleBoundary, resetToSegmentStart, restartLoop, resourceGeneration, scheduleBoundary, sound.id, validPlayback]);

  useEffect(() => {
    const settings = settingsRef.current;
    const element = audio.current;
    if (element) element.loop = settings.loop && settings.startTime === 0 && settings.endTime === null;
    if (!validPlayback(settings, durationRef.current)) {
      clearBoundary();
      if (element && !element.paused) {
        playRequest.current++;
        playIntent.current = false;
        element.pause();
      }
      return;
    }
    setError((message) => message === OUT_OF_RANGE ? "" : message);
    if (!element) return;
    if (element.currentTime < settings.startTime || element.currentTime >= (settings.endTime ?? durationRef.current)) {
      element.currentTime = settings.startTime;
      setCurrent(settings.startTime);
    }
    scheduleBoundary();
  }, [clearBoundary, scheduleBoundary, settings.endTime, settings.loop, settings.startTime, validPlayback]);

  const seekTo = (value: number) => {
    const element = audio.current;
    if (!element || !validPlayback(settings)) return;
    const end = settings.endTime ?? durationRef.current;
    const target = Math.min(end, Math.max(settings.startTime, value));
    clearBoundary();
    element.currentTime = target;
    setCurrent(target);
    if (!element.paused) scheduleBoundary();
  };

  const toggle = useCallback(() => toggleRequest.current(), []);
  const readPlayhead = () => audio.current?.currentTime ?? current;

  return { playing, current, duration, error, canPlay: duration > 0 && validPlayback(settings), prepare, toggle, stop, suspendForRemoval, seek: seekTo, readPlayhead };
}
