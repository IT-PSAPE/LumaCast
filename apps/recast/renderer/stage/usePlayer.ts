import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileEdit, FileInfo } from '../../shared/api';
import type { Clock } from './hooks';
import { useLatest } from './hooks';
import { isTrimValid, loudnessAt, playFrom } from './trim';
import type { Span } from './view';

export interface Player {
  attach(element: HTMLMediaElement | null): void;
  playing: boolean;
  /** False when the window cannot play this file, whatever was expected of it. */
  playable: boolean;
  toggle(): void;
  /** Stops, and shows the picture at a time. */
  show(time: number): void;
}

/** Plays the kept part of a file at its speed and loudness, and moves the clock along. */
export function usePlayer(file: FileInfo, clock: Clock, kept: Span, edit: FileEdit, locked: boolean): Player {
  const [element, attach] = useState<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [broken, setBroken] = useState(false);
  // Sound can only be made louder than the file through Web Audio, which needs the media to allow it.
  // A main process that does not is played plainly instead, with the volume stopping at 100%.
  const [shared, setShared] = useState(true);
  const wanted = useRef<number | null>(null);
  const booster = useRef<{ context: AudioContext; gain: GainNode } | null>(null);
  const latest = useLatest({ kept, edit });
  const speed = edit.speed ?? 1;
  const playable = file.playable && !broken;
  const url = playable ? window.recast.mediaUrl(file.id) : undefined;

  const seek = useCallback((time: number) => {
    if (!element) return;
    // One seek at a time: a new one restarts the decoder, so asking on every pointer move shows nothing at all.
    if (element.seeking || element.readyState === 0) wanted.current = time;
    else element.currentTime = time;
  }, [element]);

  const setLoudness = useCallback((time: number) => {
    if (!element) return;
    const { kept: part, edit: { speed: rate = 1, ...sound } } = latest.current;
    const loudness = loudnessAt(time, part, rate, sound);
    if (loudness > 1 && shared && !booster.current) {
      const context = new AudioContext();
      const gain = context.createGain();
      context.createMediaElementSource(element).connect(gain).connect(context.destination);
      booster.current = { context, gain };
    }
    if (booster.current) {
      element.volume = 1;
      booster.current.gain.gain.value = loudness;
    } else element.volume = Math.min(1, loudness);
  }, [element, latest, shared]);

  useEffect(() => {
    if (!element || !url) return;
    const settle = () => {
      const time = wanted.current;
      if (time === null || element.readyState === 0) return;
      wanted.current = null;
      if (Math.abs(element.currentTime - time) > 0.001) element.currentTime = time;
    };
    const fail = () => {
      setPlaying(false);
      if (shared) setShared(false);
      else setBroken(true);
    };
    const pause = () => setPlaying(false);
    wanted.current = clock.time;
    element.addEventListener('loadedmetadata', settle);
    element.addEventListener('seeked', settle);
    element.addEventListener('error', fail);
    element.addEventListener('pause', pause);
    if (shared) element.crossOrigin = 'anonymous';
    else element.removeAttribute('crossorigin');
    element.src = url;
    return () => {
      element.removeEventListener('loadedmetadata', settle);
      element.removeEventListener('seeked', settle);
      element.removeEventListener('error', fail);
      element.removeEventListener('pause', pause);
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [element, url, shared, clock]);

  // Once connected, an element stays tied to its audio context, so the context lives as long as the element.
  useEffect(() => () => {
    void booster.current?.context.close();
    booster.current = null;
  }, [element]);

  useEffect(() => { if (element) element.playbackRate = Math.max(0.0625, Math.min(16, speed)); }, [element, speed, url, playing]);

  useEffect(() => {
    if (!element || !playing) return;
    let request = 0;
    const follow = () => {
      const { end } = latest.current.kept;
      if (element.currentTime >= end || element.ended) {
        element.pause();
        clock.set(end);
        seek(end);
        return;
      }
      if (!element.seeking) clock.set(element.currentTime);
      setLoudness(element.currentTime);
      request = requestAnimationFrame(follow);
    };
    request = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(request);
  }, [element, playing, clock, latest, seek, setLoudness]);

  useEffect(() => { if (locked) element?.pause(); }, [element, locked]);

  const toggle = useCallback(() => {
    if (!element || !playable) return;
    if (!element.paused) { element.pause(); return; }
    const part = latest.current.kept;
    if (!isTrimValid(part)) return;
    const from = playFrom(clock.time, part);
    if (Math.abs(element.currentTime - from) > 0.001) element.currentTime = from;
    clock.set(from);
    setLoudness(from);
    void booster.current?.context.resume();
    setPlaying(true);
    element.play().catch(() => setPlaying(false));
  }, [element, playable, clock, latest, setLoudness]);

  const show = useCallback((time: number) => {
    if (element && !element.paused) element.pause();
    clock.set(time);
    seek(time);
  }, [element, clock, seek]);

  return { attach, playing, playable, toggle, show };
}
