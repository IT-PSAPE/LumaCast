/** The pages of the Stream settings, shared by the channel cards (which open one) and the settings pages themselves. */
export const STREAM_SETTINGS_PAGES = ['channels', 'encoding', 'recording', 'video', 'audio', 'hotkeys', 'advanced'] as const;
export type StreamSettingsPageId = typeof STREAM_SETTINGS_PAGES[number];
