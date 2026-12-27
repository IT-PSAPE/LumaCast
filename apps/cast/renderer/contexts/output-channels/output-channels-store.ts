import { create } from 'zustand';
import type { OutputDisplay } from '../../runtime/cast-gateway';
import { cleanChannelName, parseOutputChannels, usesNativeNdi, type OutputChannel } from './output-channels';
import { parseSavedShowFeeds, type ShowFeed } from './show-feeds';

const CHANNELS_KEY = 'lumacast.output-channels';
const FEEDS_KEY = 'lumacast.show-feeds';
// Session storage: a reload or crash recovery keeps what was on, a fresh launch follows each channel's auto start.
const ACTIVE_KEY = 'lumacast.active-outputs';

/** What a channel drawn in this window last reported. A channel that is on and has reported nothing is getting ready. */
export type OutputReport = { kind: 'live'; missedFrames?: number } | { kind: 'unavailable'; message: string };

/** The picture and sound of a feed, and what is wrong with it if it is not whole. */
export interface StreamFeed { stream: MediaStream; warning?: string }

interface OutputChannelsState {
  channels: readonly OutputChannel[];
  /** Channels drawn in this window that are on. NDI channels fed by Show are on when main says their sender is. */
  activeIds: ReadonlySet<string>;
  /** True until the first launch step has turned the auto start channels on. */
  launching: boolean;
  displays: readonly OutputDisplay[];
  reports: Readonly<Record<string, OutputReport>>;
  /** Feeds that Stream sources made with an earlier version still show. */
  savedFeeds: readonly ShowFeed[];
  /** The feeds a Stream source shows at the moment. */
  wantedFeedIds: readonly string[];
  /** The feeds being drawn, by feed id. */
  streamFeeds: Readonly<Record<string, StreamFeed>>;
  saveChannels: (channels: readonly OutputChannel[]) => void;
  setActive: (id: string, active: boolean) => void;
  finishLaunch: () => void;
  setDisplays: (displays: readonly OutputDisplay[]) => void;
  report: (id: string, report: OutputReport | null) => void;
  setWantedFeedIds: (ids: readonly string[]) => void;
  setStreamFeed: (id: string, feed: StreamFeed | null) => void;
}

function readActiveIds(): ReadonlySet<string> | null {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(ACTIVE_KEY) ?? 'null');
    return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === 'string')) : null;
  } catch { return null; }
}

function withEntry<T>(record: Readonly<Record<string, T>>, id: string, value: T | null): Readonly<Record<string, T>> {
  const { [id]: _previous, ...rest } = record;
  return value === null ? rest : { ...rest, [id]: value };
}

function readSaved(): Pick<OutputChannelsState, 'channels' | 'savedFeeds'> {
  const savedChannels = window.localStorage.getItem(CHANNELS_KEY);
  const channels = parseOutputChannels(savedChannels);
  const savedFeeds = parseSavedShowFeeds(window.localStorage.getItem(FEEDS_KEY), savedChannels);
  // Written before anything saves the outputs, which no longer hold the feeds.
  try { if (savedFeeds.length > 0) window.localStorage.setItem(FEEDS_KEY, JSON.stringify(savedFeeds)); } catch { /* Storage is unavailable. */ }
  return { channels, savedFeeds };
}

export const useOutputChannelsStore = create<OutputChannelsState>((set, get) => {
  const { channels, savedFeeds } = readSaved();
  const restored = readActiveIds();
  const activeIds = new Set(channels.filter((channel) => channel.destination.kind !== 'ndi' && restored?.has(channel.id)).map(({ id }) => id));
  if (restored && restored.size !== activeIds.size) {
    // Remove stopped senders from the saved session too, so a later route
    // change cannot bring one back as a display on reload.
    try { window.sessionStorage.setItem(ACTIVE_KEY, JSON.stringify([...activeIds])); } catch { /* Storage is unavailable. */ }
  }
  return {
    channels,
    // Both Show and Stream NDI senders require an explicit enable after
    // recovery. Other window-drawn channels retain their session state.
    activeIds,
    launching: restored === null,
    displays: [],
    reports: {},
    savedFeeds,
    wantedFeedIds: [],
    streamFeeds: {},
    saveChannels: (channels) => {
      const named = channels.map((channel) => ({ ...channel, name: cleanChannelName(channel.name) || channel.name }));
      window.localStorage.setItem(CHANNELS_KEY, JSON.stringify(named));
      set({ channels: named });
    },
    setActive: (id, active) => {
      const channel = get().channels.find((candidate) => candidate.id === id);
      if (active && (!channel || usesNativeNdi(channel))) return;
      const activeIds = new Set(get().activeIds);
      if (active) activeIds.add(id); else activeIds.delete(id);
      window.sessionStorage.setItem(ACTIVE_KEY, JSON.stringify([...activeIds]));
      set((state) => ({ activeIds, reports: withEntry(state.reports, id, null) }));
    },
    finishLaunch: () => {
      window.sessionStorage.setItem(ACTIVE_KEY, JSON.stringify([...get().activeIds]));
      set({ launching: false });
    },
    setDisplays: (displays) => set({ displays }),
    report: (id, report) => set((state) => ({ reports: withEntry(state.reports, id, report) })),
    setWantedFeedIds: (wantedFeedIds) => set({ wantedFeedIds }),
    setStreamFeed: (id, feed) => set((state) => ({ streamFeeds: withEntry(state.streamFeeds, id, feed) })),
  };
});
