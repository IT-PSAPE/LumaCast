import type { StreamSettingsPageId } from '@lumacast/stream-studio';
import type { SettingsTabId, StreamSettingsTabId } from '../../types/ui';

// Type-only import above: the studio itself loads with the Stream host, never with the Settings screen.

export interface StreamSettingsEntry {
  page: StreamSettingsPageId;
  tab: StreamSettingsTabId;
  label: string;
}

/** The Stream group of the Settings navigation, in the order LumaStream lists its pages. */
export const STREAM_SETTINGS_ENTRIES: readonly StreamSettingsEntry[] = [
  { page: 'channels', tab: 'stream-channels', label: 'Channels' },
  { page: 'encoding', tab: 'stream-encoding', label: 'Encoding' },
  { page: 'recording', tab: 'stream-recording', label: 'Recording' },
  { page: 'video', tab: 'stream-video', label: 'Video' },
  { page: 'audio', tab: 'stream-audio', label: 'Audio' },
  { page: 'hotkeys', tab: 'stream-hotkeys', label: 'Hotkeys' },
  { page: 'advanced', tab: 'stream-advanced', label: 'Advanced' },
];

export function streamSettingsTabFor(page: StreamSettingsPageId): StreamSettingsTabId {
  const entry = STREAM_SETTINGS_ENTRIES.find((candidate) => candidate.page === page);
  if (!entry) throw new Error(`Unknown Stream settings page: ${page}`);
  return entry.tab;
}

/** The Stream page a Settings tab shows, or `null` for one of LumaCast's own tabs. */
export function streamSettingsPageFor(tab: SettingsTabId): StreamSettingsPageId | null {
  return STREAM_SETTINGS_ENTRIES.find((entry) => entry.tab === tab)?.page ?? null;
}
