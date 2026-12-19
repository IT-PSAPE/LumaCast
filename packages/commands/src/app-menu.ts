// The app-menu command vocabulary: every command id the native application
// menu (built in app/main/application-menu.ts) can send to the renderer, and
// the renderer-computed state (enable/disable + mode flags) that drives how
// that menu is built. Moved out of app/core/ipc.ts (issue #219, wave W3) so
// the command vocabulary lives with the rest of the commands package rather
// than the IPC contract module; `APP_MENU_EVENTS`/`AppMenuEventPayloads`
// stay in app/core/ipc.ts since those describe the event/subscription
// channel shape, not the command vocabulary itself.
export const APP_MENU_COMMAND_IDS = [
  'file.reviewFile',
  'file.newPresentation',
  'file.newScene',
  'file.newLyric',
  'file.newPlaylist',
  'file.newSeparator',
  'file.newSlide',
  'file.exportCurrentItem',
  'file.exportWorkspace',
  'file.save',
  'app.openSettings',
  'app.openShortcuts',
  'edit.undo',
  'edit.redo',
  'edit.cut',
  'edit.copy',
  'edit.paste',
  'edit.duplicate',
  'edit.delete',
  'edit.clearSelection',
  'edit.selectAll',
  'view.openCommandPalette',
  'view.mode.show',
  'view.mode.stream',
  'view.mode.deckEditor',
  'view.mode.overlayEditor',
  'view.mode.themeEditor',
  'view.mode.stageEditor',
  'view.mode.automationEditor',
  'view.slideBrowser.grid',
  'view.slideBrowser.list',
  'playback.takeSlide',
  'playback.previousSlide',
  'playback.nextSlide',
  'playback.clearAllLayers',
  'playback.toggleAudienceOutput',
  'playback.toggleStageOutput',
] as const;

export type AppMenuCommandId = (typeof APP_MENU_COMMAND_IDS)[number];

export const WORKBENCH_SHORTCUT_MODES = [
  'show', 'stream', 'item-editor', 'theme-editor', 'overlay-editor', 'stage-editor', 'automation-editor',
] as const;

export const WORKBENCH_MODE_MENU = {
  show: { commandId: 'view.mode.show', label: 'Show' },
  stream: { commandId: 'view.mode.stream', label: 'Stream' },
  'item-editor': { commandId: 'view.mode.deckEditor', label: 'Edit' },
  'theme-editor': { commandId: 'view.mode.themeEditor', label: 'Themes' },
  'overlay-editor': { commandId: 'view.mode.overlayEditor', label: 'Overlays' },
  'stage-editor': { commandId: 'view.mode.stageEditor', label: 'Stage' },
  'automation-editor': { commandId: 'view.mode.automationEditor', label: 'Automations' },
} as const satisfies Record<(typeof WORKBENCH_SHORTCUT_MODES)[number], { commandId: AppMenuCommandId; label: string }>;

export interface AppMenuState {
  workbenchMode: 'show' | 'stream' | 'item-editor' | 'overlay-editor' | 'theme-editor' | 'stage-editor' | 'automation-editor' | 'settings';
  slideBrowserMode: 'grid' | 'list';
  hasCurrentPlaylist: boolean;
  hasCurrentItem: boolean;
  hasCurrentSlide: boolean;
  hasMultipleSlides: boolean;
  hasEditableSelection: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  /**
   * A text field (input, textarea, or contenteditable) has focus. On macOS a
   * field only cuts, copies, pastes, or undoes when the Edit menu item bound
   * to that chord performs the native `cut:`/`copy:`/`paste:` action, so
   * while this is true the Edit menu carries native roles instead of app
   * commands.
   */
  hasEditableFocus: boolean;
  canDuplicate: boolean;
  canDelete: boolean;
  canClearSelection: boolean;
  canTakeSlide: boolean;
  canGoToPreviousSlide: boolean;
  canGoToNextSlide: boolean;
  canExportWorkspace: boolean;
  canExportCurrentItem: boolean;
  canSave: boolean;
  canCreateStreamScene: boolean;
  canCreateStreamPlaylist: boolean;
  canSelectAll: boolean;
  hasBlockingOverlay: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  audienceOutputEnabled: boolean;
  /** False once Stage has been removed from the outputs. */
  hasStageOutput: boolean;
  stageOutputEnabled: boolean;
}
