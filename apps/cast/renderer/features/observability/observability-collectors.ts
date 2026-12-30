import { useEffect, useRef } from 'react';
import { listPoolVideos } from '@lumacast/canvas';
import { useWorkbench } from '../../contexts/workbench-context';
import { recordObsEvent, useMetricsStore, type AudioHealthSnapshot, type PageRefresh, type RendererMemorySnapshot, type VideoPlace, type VideoQualitySample, type WindowRefreshSnapshot } from './metrics-store';
import { getActiveNdiAudioContext } from '../../runtime/ndi-audio-capture';
import { castApi } from '@renderer/runtime/cast-gateway';
import { PAGE_TITLES } from './observability-constants';

const SYSTEM_METRICS_INTERVAL_MS = 2000;
const RENDERER_MEMORY_INTERVAL_MS = 1000;
const VIDEO_QUALITY_INTERVAL_MS = 1000;
const AUDIO_HEALTH_INTERVAL_MS = 250;
const WINDOW_REFRESH_INTERVAL_MS = 500;
/** One and a half refreshes of a 60 Hz display: at least one was skipped. */
const SLOW_FRAME_MS = 25;
/** Long enough for anybody to see. */
const FREEZE_MS = 200;
const FREEZE_EVENT_DEBOUNCE_MS = 1000;

interface PerformanceMemoryShim {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

// Polls main-process system metrics over IPC from the always-on app-shell
// observability runtime.
export function useSystemMetricsCollector(active: boolean): void {
  const setSystemMetrics = useMetricsStore((s) => s.setSystemMetrics);
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    async function poll() {
      try {
        const snapshot = await castApi.obsGetSystemMetrics();
        if (!cancelled) setSystemMetrics(snapshot);
      } catch (error) {
        console.error('[obs] system metrics poll failed', error);
      }
    }
    void poll();
    const id = window.setInterval(poll, SYSTEM_METRICS_INTERVAL_MS);
    return () => { cancelled = true; window.clearInterval(id); };
  }, [active, setSystemMetrics]);
}

export function useRendererMemoryCollector(active: boolean): void {
  const setRendererMemory = useMetricsStore((s) => s.setRendererMemory);
  useEffect(() => {
    if (!active) return undefined;
    function sample() {
      // performance.memory is a non-standard Chromium extension. It's
      // present in Electron but not in lib.dom.d.ts, so the cast is local.
      const mem = (performance as unknown as { memory?: PerformanceMemoryShim }).memory;
      if (!mem) {
        setRendererMemory(null);
        return;
      }
      const snapshot: RendererMemorySnapshot = {
        capturedAtMs: Date.now(),
        jsHeapSizeBytes: mem.usedJSHeapSize,
        totalJSHeapSizeBytes: mem.totalJSHeapSize,
        jsHeapLimitBytes: mem.jsHeapSizeLimit,
      };
      setRendererMemory(snapshot);
    }
    sample();
    const id = window.setInterval(sample, RENDERER_MEMORY_INTERVAL_MS);
    return () => { window.clearInterval(id); };
  }, [active, setRendererMemory]);
}

interface VideoSampleCarry {
  lastTotalDecoded: number;
  lastSampledAt: number;
}

/** Stream's videos rest in the document. Show's live outside it, in the video pool. */
function findVideos(): Array<{ video: HTMLVideoElement; src: string; place: VideoPlace; sourceId?: string }> {
  const pool = listPoolVideos().map(({ src, video, use }) => ({ video, src, place: use === 'layer' ? 'video-layer' as const : 'slide' as const }));
  const page = Array.from(document.querySelectorAll('video')).map((video) => {
    const { stageSource: sourceId, stagePreviewRuntimeSource } = video.dataset;
    const place: VideoPlace = sourceId === undefined ? 'window' : stagePreviewRuntimeSource === undefined ? 'stream' : 'stream-preview';
    return { video, src: video.currentSrc || video.src, place, sourceId };
  });
  return [...pool, ...page];
}

// Reports the playback quality (drops, decoded fps) of every video in use.
// Cheap: a couple of property reads per element per second.
export function useVideoQualityCollector(active: boolean): void {
  const setVideoQualities = useMetricsStore((s) => s.setVideoQualities);
  const carryRef = useRef<Map<string, VideoSampleCarry>>(new Map());
  const videoElementKeysRef = useRef<WeakMap<HTMLVideoElement, string>>(new WeakMap());
  const videoElementKeySeqRef = useRef(0);
  useEffect(() => {
    if (!active) return undefined;
    const carry = carryRef.current;
    const videoElementKeys = videoElementKeysRef.current;
    function getVideoElementKey(video: HTMLVideoElement): string {
      let key = videoElementKeys.get(video);
      if (key) return key;
      videoElementKeySeqRef.current += 1;
      key = `video-${videoElementKeySeqRef.current}`;
      videoElementKeys.set(video, key);
      return key;
    }
    function sample() {
      const now = Date.now();
      const samples: VideoQualitySample[] = [];
      const liveKeys = new Set<string>();
      for (const { video: el, src, place, sourceId } of findVideos()) {
        const elementKey = getVideoElementKey(el);
        liveKeys.add(elementKey);
        const quality = typeof el.getVideoPlaybackQuality === 'function'
          ? el.getVideoPlaybackQuality()
          : null;
        const totalDecoded = quality?.totalVideoFrames ?? 0;
        const dropped = quality?.droppedVideoFrames ?? 0;
        const previous = carry.get(elementKey);
        let decodedFps = 0;
        if (previous) {
          const elapsedSec = Math.max(0.001, (now - previous.lastSampledAt) / 1000);
          decodedFps = Math.max(0, (totalDecoded - previous.lastTotalDecoded) / elapsedSec);
        }
        carry.set(elementKey, { lastTotalDecoded: totalDecoded, lastSampledAt: now });

        const label = labelForVideoSrc(src, elementKey);
        samples.push({
          capturedAtMs: now,
          place,
          sourceId,
          elementKey,
          src,
          label,
          droppedVideoFrames: dropped,
          totalVideoFrames: totalDecoded,
          decodedFps,
          isPlaying: !el.paused && !el.ended && el.readyState >= 2,
          hasAudio: 'mozHasAudio' in el ? Boolean((el as unknown as { mozHasAudio: boolean }).mozHasAudio) : true,
          readyState: el.readyState,
          currentTimeSeconds: el.currentTime,
          durationSeconds: Number.isFinite(el.duration) ? el.duration : 0,
        });
      }
      // Drop carry entries for videos that are gone.
      for (const key of carry.keys()) {
        if (!liveKeys.has(key)) carry.delete(key);
      }
      setVideoQualities(samples);
    }
    sample();
    const id = window.setInterval(sample, VIDEO_QUALITY_INTERVAL_MS);
    return () => { window.clearInterval(id); };
  }, [active, setVideoQualities]);
}

function labelForVideoSrc(src: string, fallbackLabel: string): string {
  if (!src) return fallbackLabel;
  try {
    const url = new URL(src, window.location.href);
    const parts = url.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] ?? fallbackLabel;
  } catch {
    return src || fallbackLabel;
  }
}

export function useAudioHealthCollector(active: boolean): void {
  const setAudioHealth = useMetricsStore((s) => s.setAudioHealth);
  const lastClipAtRef = useRef(0);
  useEffect(() => {
    if (!active) return undefined;
    const buffer = new Float32Array(1024);
    function sample() {
      const handle = getActiveNdiAudioContext();
      if (!handle) {
        setAudioHealth(null);
        return;
      }
      const { ctx, analyser } = handle;
      analyser.getFloatTimeDomainData(buffer);
      let peak = 0;
      let sumSquares = 0;
      for (let i = 0; i < buffer.length; i++) {
        const v = buffer[i];
        const abs = Math.abs(v);
        if (abs > peak) peak = abs;
        sumSquares += v * v;
      }
      const rms = Math.sqrt(sumSquares / buffer.length);
      const clipping = peak >= 0.999;
      if (clipping) lastClipAtRef.current = Date.now();
      const snapshot: AudioHealthSnapshot = {
        contextState: ctx.state,
        baseLatencyMs: (ctx.baseLatency ?? 0) * 1000,
        outputLatencyMs: (ctx.outputLatency ?? 0) * 1000,
        sampleRate: ctx.sampleRate,
        peakLevel: peak,
        rmsLevel: rms,
        clippingDetected: Date.now() - lastClipAtRef.current < 2000,
      };
      setAudioHealth(snapshot);
    }
    sample();
    const id = window.setInterval(sample, AUDIO_HEALTH_INTERVAL_MS);
    return () => { window.clearInterval(id); };
  }, [active, setAudioHealth]);
}

// Measures how often the window redraws, by the page that is open: the pages
// share one window and one thread, so a page that is not open has no figure.
// Outputs, streams and recordings keep their own time.
export function useWindowRefreshCollector(active: boolean): void {
  const setWindowRefresh = useMetricsStore((s) => s.setWindowRefresh);
  const { state: { workbenchMode } } = useWorkbench();
  const workbenchModeRef = useRef(workbenchMode);
  workbenchModeRef.current = workbenchMode;
  useEffect(() => {
    if (!active) return undefined;
    const pages: WindowRefreshSnapshot = {};
    let lastTimestamp = 0;
    let lastPublishedAt = 0;
    let lastFreezeEventAt = 0;

    function count(interval: number) {
      const page = workbenchModeRef.current;
      const { frames, totalMs, slowFrames, longestMs }: PageRefresh = pages[page] ?? { frames: 0, totalMs: 0, slowFrames: 0, longestMs: 0 };
      pages[page] = {
        frames: frames + 1,
        totalMs: totalMs + interval,
        slowFrames: slowFrames + (interval > SLOW_FRAME_MS ? 1 : 0),
        longestMs: Math.max(longestMs, interval),
      };
      const now = Date.now();
      if (interval >= FREEZE_MS && now - lastFreezeEventAt >= FREEZE_EVENT_DEBOUNCE_MS) {
        lastFreezeEventAt = now;
        recordObsEvent('system', 'The window froze for a moment', { page: PAGE_TITLES[page], durationMs: interval }, 'warn');
      }
      if (now - lastPublishedAt >= WINDOW_REFRESH_INTERVAL_MS) {
        lastPublishedAt = now;
        setWindowRefresh({ ...pages });
      }
    }

    function tick(timestamp: number) {
      if (document.visibilityState !== 'visible') lastTimestamp = 0;
      else {
        if (lastTimestamp > 0) count(timestamp - lastTimestamp);
        lastTimestamp = timestamp;
      }
      rafId = requestAnimationFrame(tick);
    }
    // A hidden window is not redrawn at all, so the time it was hidden is no freeze.
    const handleVisibilityChange = () => { lastTimestamp = 0; };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    let rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [active, setWindowRefresh]);
}
