import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { StatusFiguresProps } from '@lumacast/ui';
import type { SystemFigures } from '@lumacast/protocol';
import { castApi } from '@renderer/runtime/cast-gateway';

// Figures for the status bar, in every mode and with no dependency on the
// stream runtime:
//  - CPU, memory: polled from main (`getSystemFigures`) every second while the
//    window is visible.
//  - Frame rate: the measured draw rate of the renderer, counted in short
//    requestAnimationFrame bursts so an idle app is not kept awake.
//  - Network: online or offline.
// A later slice supplies streaming figures (bitrate, dropped frames) and the
// recording volume's free space through `publishStreamFigures`.

export const SYSTEM_FIGURES_INTERVAL_MS = 1000;
const FRAME_RATE_INTERVAL_MS = 2000;
export const FRAME_RATE_BURST_MS = 500;

export interface PublishedStreamFigures {
  /** Outgoing kbps. Present only while streaming. */
  bitrateKbps?: number | null;
  droppedFrames?: number | null;
  droppedPercent?: number | null;
  /** Missed NDI send intervals and the highest encoder repetition count among live destinations. */
  captureMissedFrames?: number;
  ndiMissedFrames?: number;
  repeatedFrames?: number;
  /** Free space of the recording volume. Left out of the bar when absent. */
  diskFreeBytes?: number | null;
}

interface PublishedFiguresState {
  published: PublishedStreamFigures | null;
  publish: (figures: PublishedStreamFigures | null) => void;
}

const usePublishedFigures = create<PublishedFiguresState>()((set) => ({
  published: null,
  publish: (published) => set({ published }),
}));

/** Supplies (or, with `null`, clears) the streaming and recording figures shown in the status bar. */
export function publishStreamFigures(figures: PublishedStreamFigures | null): void {
  usePublishedFigures.getState().publish(figures);
}

/** Stream's own summary for the start of the status bar: what is running (or failed) right now. */
export interface StreamSummary {
  text: string;
  tone: 'success' | 'warning' | 'error';
}

const useStreamSummaryStore = create<{ summary: StreamSummary | null }>()(() => ({ summary: null }));

/** Supplies (or, with `null`, clears) Stream's live, recording or failed summary. */
export function publishStreamSummary(summary: StreamSummary | null): void {
  const current = useStreamSummaryStore.getState().summary;
  if (current === summary || (current && summary && current.text === summary.text && current.tone === summary.tone)) return;
  useStreamSummaryStore.setState({ summary });
}

export function useStreamSummary(): StreamSummary | null {
  return useStreamSummaryStore((state) => state.summary);
}

/** Resolves with frames per second counted over one burst of animation frames. */
export function measureFrameRate(durationMs: number, isCancelled: () => boolean = () => false): Promise<number | null> {
  return new Promise((resolve) => {
    let frames = 0;
    let start: number | null = null;
    function tick(timestamp: number) {
      if (isCancelled() || document.visibilityState !== 'visible') {
        resolve(null);
        return;
      }
      if (start === null) {
        start = timestamp;
      } else {
        frames += 1;
        const elapsed = timestamp - start;
        if (elapsed >= durationMs) {
          resolve(frames / (elapsed / 1000));
          return;
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
}

function useWhileVisible<T>(start: (onValue: (value: T) => void) => () => void, onValue: (value: T) => void): void {
  useEffect(() => {
    let stop: (() => void) | undefined;
    function sync() {
      if (document.visibilityState === 'visible') {
        stop ??= start(onValue);
      } else {
        stop?.();
        stop = undefined;
      }
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      stop?.();
    };
  }, [start, onValue]);
}

function pollSystemFigures(onFigures: (figures: SystemFigures) => void): () => void {
  let cancelled = false;
  async function poll() {
    try {
      const figures = await castApi.getSystemFigures?.();
      if (!cancelled && figures) onFigures(figures);
    } catch (error) {
      console.error('[status] system figures poll failed', error);
    }
  }
  void poll();
  const id = window.setInterval(poll, SYSTEM_FIGURES_INTERVAL_MS);
  return () => { cancelled = true; window.clearInterval(id); };
}

function sampleFrameRate(onFps: (fps: number) => void): () => void {
  let cancelled = false;
  async function burst() {
    const fps = await measureFrameRate(FRAME_RATE_BURST_MS, () => cancelled);
    if (!cancelled && fps !== null) onFps(fps);
  }
  void burst();
  const id = window.setInterval(burst, FRAME_RATE_INTERVAL_MS);
  return () => { cancelled = true; window.clearInterval(id); };
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** Everything the status bar's `StatusFigures` shows. Figures not measured yet are `undefined`. */
export function useStatusFigures(): StatusFiguresProps & Pick<PublishedStreamFigures, 'ndiMissedFrames' | 'repeatedFrames' | 'captureMissedFrames'> {
  const [system, setSystem] = useState<SystemFigures | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const online = useOnline();
  const published = usePublishedFigures((state) => state.published);

  useWhileVisible(pollSystemFigures, setSystem);
  useWhileVisible(sampleFrameRate, setFps);

  return {
    network: online ? 'online' : 'offline',
    bitrateKbps: published?.bitrateKbps,
    droppedFrames: published?.droppedFrames,
    droppedPercent: published?.droppedPercent,
    captureMissedFrames: published?.captureMissedFrames,
    repeatedFrames: published?.repeatedFrames,
    ndiMissedFrames: published?.ndiMissedFrames,
    cpuPercent: system?.cpuPercent,
    memoryBytes: system?.memoryBytes,
    memoryEstimated: system?.memoryEstimated,
    diskFreeBytes: published?.diskFreeBytes ?? system?.diskFreeBytes,
    fps,
  };
}
