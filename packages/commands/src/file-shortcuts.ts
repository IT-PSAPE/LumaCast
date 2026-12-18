import type { AppMenuCommandId, AppMenuState } from './app-menu';

export type FileCommandId = Extract<AppMenuCommandId, `file.${string}`>;

interface FileShortcut {
  label: string;
  accelerator: string;
  requires?: 'hasCurrentPlaylist' | 'hasCurrentItem' | 'canExportWorkspace';
}

// Shared by the native File menu, keyboard dispatch and the Settings reference.
export const FILE_SHORTCUTS: Readonly<Record<FileCommandId, FileShortcut>> = {
  'file.newPresentation': { label: 'New Presentation', accelerator: 'CmdOrCtrl+N' },
  'file.newLyric': { label: 'New Lyric', accelerator: 'CmdOrCtrl+Shift+L' },
  'file.newPlaylist': { label: 'New Playlist', accelerator: 'CmdOrCtrl+Shift+P' },
  'file.newSeparator': { label: 'New Separator', accelerator: 'CmdOrCtrl+Shift+S', requires: 'hasCurrentPlaylist' },
  'file.newSlide': { label: 'New Slide', accelerator: 'CmdOrCtrl+Shift+N', requires: 'hasCurrentItem' },
  'file.exportCurrentItem': { label: 'Export Current Item…', accelerator: 'CmdOrCtrl+E', requires: 'hasCurrentItem' },
  'file.exportWorkspace': { label: 'Export Workspace…', accelerator: 'CmdOrCtrl+Shift+E', requires: 'canExportWorkspace' },
};

export function fileCommandEnabled(command: FileCommandId, state: AppMenuState): boolean {
  const { requires } = FILE_SHORTCUTS[command];
  return !requires || state[requires];
}

const byAccelerator = new Map(
  (Object.keys(FILE_SHORTCUTS) as FileCommandId[]).map(id => [FILE_SHORTCUTS[id].accelerator, id]),
);

export function fileCommandForEvent(event: KeyboardEvent): FileCommandId | null {
  if (event.ctrlKey === event.metaKey || event.altKey || event.key.length !== 1) return null;
  const chord = `CmdOrCtrl+${event.shiftKey ? 'Shift+' : ''}${event.key.toUpperCase()}`;
  return byAccelerator.get(chord) ?? null;
}
