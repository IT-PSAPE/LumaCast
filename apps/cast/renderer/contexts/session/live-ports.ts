import { useLayoutEffect } from 'react';
import type { SessionActionResult, SessionLiveIntent, SessionLiveState } from '@lumacast/protocol';

// Each provider that holds something live hands the session bridge one port.
// A registry, not a context: providers are nested, and the bridge sits below all of them.

export type LivePortName = 'navigation' | 'slide' | 'playback' | 'timers' | 'schedules' | 'automation';
const LIVE_PORT_NAMES: readonly LivePortName[] = ['navigation', 'slide', 'playback', 'timers', 'schedules', 'automation'];

export interface LivePort {
  /** This provider's part of what is live, on this machine's clock. */
  read?(): Partial<SessionLiveState>;
  /** Shows the host's state. Passes no gate and fires no events. `toLocal` turns a host time into a local one. */
  apply(state: SessionLiveState, toLocal: (hostMs: number) => number): void;
  /** Runs another operator's action. Undefined when the intent belongs to another provider. */
  perform?(intent: SessionLiveIntent): SessionActionResult | undefined;
}

const ports = new Map<LivePortName, LivePort>();
const listeners = new Set<() => void>();

/** Something live changed. Media clocks call this on play, pause and seek; state changes re-register instead. */
export function notifyLiveChange(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribeLiveChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** `port` must be memoised on what `read` returns: a new identity is what tells the bridge to publish. */
export function useLivePort(name: LivePortName, port: LivePort): void {
  useLayoutEffect(() => {
    ports.set(name, port);
    notifyLiveChange();
    return () => { if (ports.get(name) === port) ports.delete(name); };
  }, [name, port]);
}

const idleTransport = (): SessionLiveState['audio'] => ({
  assetId: null, playing: false, loop: true, muted: false, volume: 1, positionSeconds: 0, sampledAtMs: 0,
});

/** Nothing live, with every control where `settings` has it, or else where a fresh launch puts it. */
export const emptyLiveState = (settings?: OperatorSettings | null): SessionLiveState => ({
  contentSeq: 0, slide: null, contentVisible: true, mediaAssetId: null, overlayMode: settings?.overlayMode ?? 'single', overlays: [], stageId: null, stageMessage: null,
  audio: { ...idleTransport(), ...settings?.audio }, video: { ...idleTransport(), ...settings?.video },
  timers: {}, activeSyncKind: null, scheduleSuspended: false, automationRuns: [],
});

type TransportSettings = Pick<SessionLiveState['audio'], 'loop' | 'muted' | 'volume'>;
/** Controls an operator leaves in place between shows, as opposed to what is on. */
export interface OperatorSettings {
  overlayMode: SessionLiveState['overlayMode'];
  audio: TransportSettings;
  video: TransportSettings;
}

export function readOperatorSettings(): OperatorSettings | null {
  const state = readLiveState(0);
  if (!state) return null;
  const settingsOf = ({ loop, muted, volume }: SessionLiveState['audio']): TransportSettings => ({ loop, muted, volume });
  return { overlayMode: state.overlayMode, audio: settingsOf(state.audio), video: settingsOf(state.video) };
}

/** Null until every provider is mounted, so a half-built state never reaches the other machines. */
export function readLiveState(contentSeq: number): SessionLiveState | null {
  if (LIVE_PORT_NAMES.some((name) => !ports.has(name))) return null;
  const state = emptyLiveState();
  for (const port of ports.values()) Object.assign(state, port.read?.());
  return { ...state, contentSeq };
}

export function applyLiveState(state: SessionLiveState, clockOffsetMs: number): void {
  for (const port of ports.values()) port.apply(state, (hostMs) => hostMs - clockOffsetMs);
}

export function performLiveIntent(intent: SessionLiveIntent): SessionActionResult {
  for (const port of ports.values()) {
    const result = port.perform?.(intent);
    if (result) return result;
  }
  return { ok: false, reason: 'The host cannot do that right now' };
}

export const PERFORMED: SessionActionResult = { ok: true };
export const performRefused = (reason: string): SessionActionResult => ({ ok: false, reason });

// ─── Publishing while the host is still restoring itself ────────────

let holds = 0;
/** After a renderer crash the host starts blank. Holding stops that blank reaching every other machine. */
export function holdLivePublishing(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    notifyLiveChange();
  };
}
export const isLivePublishingHeld = (): boolean => holds > 0;
