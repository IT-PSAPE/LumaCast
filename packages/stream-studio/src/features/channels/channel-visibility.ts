import { useCallback, useSyncExternalStore } from 'react';

/** Every output a channel card can show, in the order the cards and the Add menu list them. */
export const CHANNEL_KINDS = ['youtube', 'zoom', 'recording', 'ndi', 'replay', 'custom'] as const;
export type ChannelKind = typeof CHANNEL_KINDS[number];

export const CHANNEL_LABELS: Readonly<Record<ChannelKind, string>> = {
  youtube: 'YouTube',
  zoom: 'Zoom',
  recording: 'Recording',
  ndi: 'NDI',
  replay: 'Replay buffer',
  custom: 'Custom server',
};

/** Shown until the operator adds or removes a channel. */
export const DEFAULT_CHANNEL_KINDS: readonly ChannelKind[] = ['youtube', 'zoom', 'recording', 'ndi', 'replay'];

/** Remembered per computer, the same way the workbench layout is. */
export const CHANNELS_STORAGE_KEY = 'lumacast.stream.channels';

function isChannelKind(value: unknown): value is ChannelKind {
  return typeof value === 'string' && (CHANNEL_KINDS as readonly string[]).includes(value);
}

/** Reads the stored list; anything unreadable falls back to the default. Always returned in card order. */
export function parseChannelKinds(raw: string | null): ChannelKind[] {
  if (raw === null) return [...DEFAULT_CHANNEL_KINDS];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_CHANNEL_KINDS];
    const stored = new Set(parsed.filter(isChannelKind));
    return CHANNEL_KINDS.filter((kind) => stored.has(kind));
  } catch {
    return [...DEFAULT_CHANNEL_KINDS];
  }
}

function isDefaultList(kinds: readonly ChannelKind[]): boolean {
  return kinds.length === DEFAULT_CHANNEL_KINDS.length && kinds.every((kind, index) => kind === DEFAULT_CHANNEL_KINDS[index]);
}

const listeners = new Set<() => void>();
let cache: { raw: string | null; value: ChannelKind[] } | null = null;

function readRaw(): string | null {
  try { return window.localStorage.getItem(CHANNELS_STORAGE_KEY); } catch { return null; }
}

function snapshot(): ChannelKind[] {
  const raw = readRaw();
  if (cache?.raw !== raw) cache = { raw, value: parseChannelKinds(raw) };
  return cache.value;
}

function write(kinds: ChannelKind[]): void {
  try {
    if (isDefaultList(kinds)) window.localStorage.removeItem(CHANNELS_STORAGE_KEY);
    else window.localStorage.setItem(CHANNELS_STORAGE_KEY, JSON.stringify(kinds));
  } catch { /* The list is a convenience; the session still works without storage. */ }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === CHANNELS_STORAGE_KEY) listener(); };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export interface ChannelVisibility {
  /** Channels with a card, in card order. */
  shown: readonly ChannelKind[];
  /** Channels without a card yet, for the Add menu. */
  available: readonly ChannelKind[];
  add(kind: ChannelKind): void;
  remove(kind: ChannelKind): void;
}

/**
 * Which channels have a card. Every caller reads the same remembered list, so an Add menu in a tab row and the card
 * list below it stay in step.
 */
export function useChannelVisibility(): ChannelVisibility {
  const shown = useSyncExternalStore(subscribe, snapshot, snapshot);
  const add = useCallback((kind: ChannelKind) => {
    const current = snapshot();
    if (!current.includes(kind)) write(CHANNEL_KINDS.filter((item) => item === kind || current.includes(item)));
  }, []);
  const remove = useCallback((kind: ChannelKind) => {
    const current = snapshot();
    if (current.includes(kind)) write(current.filter((item) => item !== kind));
  }, []);
  return { shown, available: CHANNEL_KINDS.filter((kind) => !shown.includes(kind)), add, remove };
}
