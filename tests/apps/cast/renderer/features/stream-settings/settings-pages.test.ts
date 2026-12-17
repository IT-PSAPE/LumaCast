import { describe, expect, it } from 'vitest';
import { STREAM_SETTINGS_ENTRIES, streamSettingsPageFor, streamSettingsTabFor } from '../../../../../../apps/cast/renderer/features/stream-settings';

describe('Stream settings pages', () => {
  it('lists LumaStream\'s pages in its order, labelled for the Stream group', () => {
    expect(STREAM_SETTINGS_ENTRIES.map((entry) => entry.label)).toEqual(['Channels', 'Encoding', 'Recording', 'Video', 'Audio', 'Hotkeys', 'Advanced']);
    expect(STREAM_SETTINGS_ENTRIES.map((entry) => entry.page)).toEqual(['channels', 'encoding', 'recording', 'video', 'audio', 'hotkeys', 'advanced']);
  });

  it('maps every page to its own tab and back', () => {
    const tabs = new Set<string>();
    for (const entry of STREAM_SETTINGS_ENTRIES) {
      expect(streamSettingsTabFor(entry.page)).toBe(entry.tab);
      expect(streamSettingsPageFor(entry.tab)).toBe(entry.page);
      tabs.add(entry.tab);
    }
    expect(tabs.size).toBe(STREAM_SETTINGS_ENTRIES.length);
  });

  it('leaves LumaCast\'s own tabs alone', () => {
    for (const tab of ['appearance', 'output', 'overlays', 'media', 'assistant', 'observability', 'transfer'] as const) {
      expect(streamSettingsPageFor(tab as never)).toBeNull();
    }
  });
});
