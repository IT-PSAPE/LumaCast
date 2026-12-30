import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { SystemMetricsSnapshot } from '@lumacast/protocol';
import type { ObsEventCategory, ObsEventLevel } from '../../contexts/observability-port';
import type { WorkbenchMode } from '../../types/ui';
import { hideAddresses } from './observability-format';
export type { ObsEventCategory, ObsEventLevel } from '../../contexts/observability-port';

// Ring-buffered domain events for the observability timeline: the recent tail
// for in-app display. What goes to the console ends up in the log file of the
// main process: problems of streams and recordings always, the rest on request.

export interface ObsEvent {
  id: number;
  /** When it happened, the last time for a repeated event. */
  capturedAtMs: number;
  firstCapturedAtMs: number;
  /** How often it happened in a row. */
  count: number;
  category: ObsEventCategory;
  level: ObsEventLevel;
  message: string;
  details?: Record<string, unknown>;
}

/** Where a video is used. `window` is any other video element in this window. */
export type VideoPlace = 'video-layer' | 'slide' | 'stream' | 'stream-preview' | 'window';

export interface VideoQualitySample {
  capturedAtMs: number;
  place: VideoPlace;
  /** The Stream source it belongs to. */
  sourceId?: string;
  elementKey: string;
  src: string;
  // Best-effort label — uses src basename or a counter when unknown.
  label: string;
  droppedVideoFrames: number;
  totalVideoFrames: number;
  // Browser-internal rolling decoded fps if available, otherwise our own
  // recent decode count divided by the elapsed sample interval.
  decodedFps: number;
  isPlaying: boolean;
  hasAudio: boolean;
  readyState: number;
  currentTimeSeconds: number;
  durationSeconds: number;
}

export interface AudioHealthSnapshot {
  contextState: AudioContextState | null;
  baseLatencyMs: number;
  outputLatencyMs: number;
  sampleRate: number;
  peakLevel: number;
  rmsLevel: number;
  clippingDetected: boolean;
}

/** How the window redrew while one page was open. */
export interface PageRefresh {
  frames: number;
  totalMs: number;
  /** Took so long that at least one redraw was skipped. */
  slowFrames: number;
  longestMs: number;
}

/** By page. Every page shares the one window, so only the page that is open can be measured. */
export type WindowRefreshSnapshot = Partial<Record<WorkbenchMode, PageRefresh>>;

export interface RendererMemorySnapshot {
  capturedAtMs: number;
  jsHeapSizeBytes: number;
  totalJSHeapSizeBytes: number;
  jsHeapLimitBytes: number;
}

const EVENT_RING_LIMIT = 500;
const MIRROR_TO_LOGS_STORAGE_KEY = 'obs-mirror-events-to-logs';
let eventIdSeq = 0;

function readMirrorEventsToConsole(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(MIRROR_TO_LOGS_STORAGE_KEY) === '1';
}

type EventDetails = Record<string, unknown>;

/** Addresses can carry a stream key or a password, so only their host is kept. */
function cleanDetails(details: EventDetails): EventDetails {
  return Object.fromEntries(Object.entries(details)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, typeof value === 'string' ? hideAddresses(value) : value]));
}

/** Measurements (`…Ms`) differ each time and do not make it another event. */
function sameEvent(event: ObsEvent, next: Pick<ObsEvent, 'category' | 'level' | 'message' | 'details'>): boolean {
  const identity = (details: EventDetails | undefined) => JSON.stringify(details, (key, value: unknown) => (key.endsWith('Ms') ? undefined : value));
  return event.category === next.category && event.level === next.level && event.message === next.message
    && identity(event.details) === identity(next.details);
}

/** The log file is what we get to see after a problem, so it always has these. */
function alwaysLogged(category: ObsEventCategory, level: ObsEventLevel): boolean {
  return (category === 'stream' || category === 'recording') && level !== 'info';
}

interface MetricsStoreState {
  events: ObsEvent[];
  videoQualities: Record<string, VideoQualitySample>;
  audioHealth: AudioHealthSnapshot | null;
  windowRefresh: WindowRefreshSnapshot;
  rendererMemory: RendererMemorySnapshot | null;
  systemMetrics: SystemMetricsSnapshot | null;
  mirrorEventsToConsole: boolean;

  recordEvent: (
    category: ObsEventCategory,
    message: string,
    details?: Record<string, unknown>,
    level?: ObsEventLevel,
  ) => void;
  clearEvents: () => void;
  setVideoQualities: (entries: VideoQualitySample[]) => void;
  setAudioHealth: (snapshot: AudioHealthSnapshot | null) => void;
  setWindowRefresh: (snapshot: WindowRefreshSnapshot) => void;
  setRendererMemory: (snapshot: RendererMemorySnapshot | null) => void;
  setSystemMetrics: (snapshot: SystemMetricsSnapshot | null) => void;
  setMirrorEventsToConsole: (enabled: boolean) => void;
}

export const useMetricsStore = create<MetricsStoreState>()((set, get) => ({
  events: [],
  videoQualities: {},
  audioHealth: null,
  windowRefresh: {},
  rendererMemory: null,
  systemMetrics: null,
  mirrorEventsToConsole: readMirrorEventsToConsole(),

  recordEvent: (category, message, details, level = 'info') => {
    const capturedAtMs = Date.now();
    const event = { category, level, message: hideAddresses(message), details: details && cleanDetails(details) };
    set(({ events }) => {
      const last = events.at(-1);
      if (last && sameEvent(last, event)) {
        return { events: [...events.slice(0, -1), { ...last, details: event.details, capturedAtMs, count: last.count + 1 }] };
      }
      const kept = events.length >= EVENT_RING_LIMIT ? events.slice(1) : events;
      return { events: [...kept, { ...event, id: ++eventIdSeq, capturedAtMs, firstCapturedAtMs: capturedAtMs, count: 1 }] };
    });
    if (!get().mirrorEventsToConsole && !alwaysLogged(category, level)) return;
    const detailsText = event.details ? ` ${JSON.stringify(event.details)}` : '';
    const line = `[obs] ${category} :: ${event.message}${detailsText}`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  },
  clearEvents: () => set({ events: [] }),
  setVideoQualities: (entries) => set(() => {
    const map: Record<string, VideoQualitySample> = {};
    for (const entry of entries) map[entry.elementKey] = entry;
    return { videoQualities: map };
  }),
  setAudioHealth: (snapshot) => set({ audioHealth: snapshot }),
  setWindowRefresh: (snapshot) => set({ windowRefresh: snapshot }),
  setRendererMemory: (snapshot) => set({ rendererMemory: snapshot }),
  setSystemMetrics: (snapshot) => set({ systemMetrics: snapshot }),
  setMirrorEventsToConsole: (enabled) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(MIRROR_TO_LOGS_STORAGE_KEY, enabled ? '1' : '0');
    }
    set({ mirrorEventsToConsole: enabled });
  },
}));

export { useShallow };

// Non-React entry for any code path (effects, callbacks, IPC handlers). It
// must never throw into live code.
export function recordObsEvent(
  category: ObsEventCategory,
  message: string,
  details?: Record<string, unknown>,
  level?: ObsEventLevel,
): void {
  try {
    useMetricsStore.getState().recordEvent(category, message, details, level);
  } catch (error) {
    console.error('[obs] event could not be recorded', error);
  }
}
