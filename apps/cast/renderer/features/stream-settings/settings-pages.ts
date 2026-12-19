import type { StreamSettingsPageId } from '@lumacast/stream-studio';
import type { SettingsTabId, StreamSettingsTabId } from '../../types/ui';

// Type-only import above: the studio itself loads with the Stream host, never with the Settings screen.

export interface StreamSettingsEntry {
  page: StreamSettingsPageId;
  tab: StreamSettingsTabId;
}

/** Every page the studio draws and the Settings tab that opens it. The Settings screen names and groups the tabs. */
export const STREAM_SETTINGS_ENTRIES: readonly StreamSettingsEntry[] = [
  { page: 'channels', tab: 'stream-channels' },
  { page: 'encoding', tab: 'stream-encoding' },
  { page: 'recording', tab: 'stream-recording' },
  { page: 'video', tab: 'stream-video' },
  { page: 'audio', tab: 'stream-audio' },
  { page: 'advanced', tab: 'stream-advanced' },
];

export function streamSettingsTabFor(page: StreamSettingsPageId): StreamSettingsTabId | 'shortcuts' {
  if (page === 'hotkeys') return 'shortcuts';
  const entry = STREAM_SETTINGS_ENTRIES.find((candidate) => candidate.page === page);
  if (!entry) throw new Error(`Unknown Stream settings page: ${page}`);
  return entry.tab;
}

/** The Stream page a Settings tab shows, or `null` for one of LumaCast's own tabs. */
export function streamSettingsPageFor(tab: SettingsTabId): StreamSettingsPageId | null {
  return STREAM_SETTINGS_ENTRIES.find((entry) => entry.tab === tab)?.page ?? null;
}
