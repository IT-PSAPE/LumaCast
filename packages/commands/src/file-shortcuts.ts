import type { AppMenuCommandId, AppMenuState } from './app-menu';
import { hasPrimaryModifier } from './shortcut-matching';

export type FileCommandId = Extract<AppMenuCommandId, `file.${string}`>;

interface FileShortcut {
  label: string;
  accelerator: string;
  requires?: 'hasCurrentPlaylist' | 'hasCurrentItem' | 'canExportCurrentItem' | 'canExportWorkspace' | 'canSave'
    | 'canCreateStreamScene' | 'canCreateStreamPlaylist';
}

// Shared by the native File menu, keyboard dispatch and the Settings reference.
export const FILE_SHORTCUTS: Readonly<Record<FileCommandId, FileShortcut>> = {
  'file.reviewFile': { label: 'Review LumaCast File…', accelerator: 'CmdOrCtrl+O' },
  'file.newPresentation': { label: 'New Presentation', accelerator: 'CmdOrCtrl+N' },
  'file.newScene': { label: 'New Stream Scene', accelerator: 'CmdOrCtrl+N', requires: 'canCreateStreamScene' },
  'file.newLyric': { label: 'New Lyric', accelerator: 'CmdOrCtrl+Shift+L' },
  'file.newPlaylist': { label: 'New Playlist', accelerator: 'CmdOrCtrl+Shift+P' },
  'file.newSeparator': { label: 'New Separator', accelerator: 'CmdOrCtrl+Shift+S', requires: 'hasCurrentPlaylist' },
  'file.newSlide': { label: 'New Slide', accelerator: 'CmdOrCtrl+Shift+N', requires: 'hasCurrentItem' },
  'file.exportCurrentItem': { label: 'Export Item…', accelerator: 'CmdOrCtrl+E', requires: 'canExportCurrentItem' },
  'file.exportWorkspace': { label: 'Export Workspace…', accelerator: 'CmdOrCtrl+Shift+E', requires: 'canExportWorkspace' },
  'file.save': { label: 'Save Changes', accelerator: 'CmdOrCtrl+S', requires: 'canSave' },
};

export function fileCommandEnabled(command: FileCommandId, state: AppMenuState): boolean {
  if (state.workbenchMode === 'settings') return false;
  if (state.workbenchMode === 'stream') {
    return command === 'file.newScene' ? state.canCreateStreamScene
      : command === 'file.newPlaylist' && state.canCreateStreamPlaylist;
  }
  if (command === 'file.newScene') return false;
  const { requires } = FILE_SHORTCUTS[command];
  return !requires || state[requires];
}

export function fileCommandForEvent(
  event: KeyboardEvent, platform: 'darwin' | 'other' = 'other', mode: AppMenuState['workbenchMode'] = 'show',
): FileCommandId | null {
  if (event.isComposing || event.key === 'Dead' || event.getModifierState?.('AltGraph')
    || !hasPrimaryModifier(event, platform) || event.altKey || event.key.length !== 1) return null;
  const chord = `CmdOrCtrl+${event.shiftKey ? 'Shift+' : ''}${event.key.toUpperCase()}`;
  for (const id of Object.keys(FILE_SHORTCUTS) as FileCommandId[]) {
    if (FILE_SHORTCUTS[id].accelerator !== chord) continue;
    if (mode === 'stream' ? id === 'file.newScene' || id === 'file.newPlaylist' : id !== 'file.newScene') return id;
  }
  return null;
}
