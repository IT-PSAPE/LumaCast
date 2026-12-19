// The canonical action registry (resolves `TODO(commands-canonical-ids)`,
// continued from `actions.ts`). `ActionId` is the one string-literal-union
// namespace every command surface — keyboard shortcuts, the native app menu,
// the command palette, the in-app agent, and the MCP server — maps into.
// `ACTION_METADATA` is the source of truth an agent principal reads to
// decide whether an action is safe to call and what it does; the two
// `*_TO_ACTION_ID` maps translate the two legacy vocabularies in this
// package (`ShortcutActionId`, `AppMenuCommandId`) into this space so a
// caller can go from "the user pressed Cmd+D" or "the Edit menu sent
// edit.duplicate" straight to a canonical action id.
//
// Naming: `<domain>.<verbNoun>`, lower camel case after the dot. One id per
// agent-meaningful operation, not one id per RPC method — several legacy
// per-type methods (e.g. `renamePresentation`/`renameLyric`, or
// `createPresentation`/`createLyric`/`createItem`) collapse into a single
// generic action (`item.rename`, `item.create`) because they differ only in
// which table the id happens to live in, a distinction the domain model
// already erases via `ItemRef`/`ItemType`.
import type { AppMenuCommandId } from './app-menu';
import type { ShortcutActionId } from './shortcuts';
import type { ActionId, ActionMetadata } from './action-ids';
import { CANVAS_ACTION_METADATA } from './action-metadata-canvas';
import { EDITOR_ACTION_METADATA } from './action-metadata-editor';
import { LIBRARY_ACTION_METADATA } from './action-metadata-library';
import { SYSTEM_ACTION_METADATA } from './action-metadata-system';

export type { ActionId, ActionMetadata } from './action-ids';

/**
 * Every action's metadata. `ActionId` is the key set of the per-domain tables
 * spread together here, so a declared action is always an `ActionId`.
 */
export const ACTION_METADATA: Readonly<Record<ActionId, ActionMetadata>> = {
  ...LIBRARY_ACTION_METADATA,
  ...SYSTEM_ACTION_METADATA,
  ...CANVAS_ACTION_METADATA,
  ...EDITOR_ACTION_METADATA,
};

// These edits can change live playback later without a further operator
// action. They require both permission to edit and permission to broadcast.
export function isPlaybackAutomationEdit(actionId: ActionId): boolean {
  return actionId === 'triggerBinding.create' || actionId === 'cue.update'
    || actionId === 'automation.update' || actionId === 'schedule.save';
}

export const ACTION_IDS: readonly ActionId[] = Object.keys(ACTION_METADATA) as ActionId[];

// `ShortcutActionId` predates this registry (see the package-level TODO this
// file resolves). F6 focus cycling has no agent-meaningful action. Two pairs of
// dual-purpose shortcuts collapse to the branch judged canonical:
//   - `nudgeOrGoNext`/`nudgeOrGoPrev` -> `slide.next`/`slide.previous`: both
//     only nudge an element when editing WITH a selection; their `always`
//     context and primary behavior is slide navigation.
// `deleteSelected` is scoped to a focused canvas selection.
export const SHORTCUT_ACTION_TO_ACTION_ID: Readonly<Record<ShortcutActionId, ActionId | null>> = {
  copySelection: 'element.copy',
  cutSelection: 'element.cut',
  pasteSelection: 'element.paste',
  duplicateSelection: 'element.duplicateSelection',
  undo: 'edit.undo',
  redo: 'edit.redo',
  globalUndo: 'edit.undo',
  globalRedo: 'edit.redo',
  openCommandPalette: 'commandPalette.open',
  openSettings: 'workbench.openSettings',
  openShortcuts: 'workbench.openSettings',
  switchWorkbenchMode: 'workbench.setMode',
  focusNextPanel: null,
  setSlideBrowserMode: 'workbench.setSlideBrowserMode',
  takeSlide: 'slide.take',
  deleteSelected: 'element.deleteMany',
  clearSelection: 'element.clearSelection',
  nudgeOrGoNext: 'slide.next',
  nudgeOrGoPrev: 'slide.previous',
  nudgeUp: 'element.nudge',
  nudgeDown: 'element.nudge',
  activateSlide: 'slide.activate',
  groupSelection: 'element.group',
  ungroupSelection: 'element.ungroup',
  clearAllLayers: 'layer.clearAll',
};

// `AppMenuCommandId` predates this registry too (same TODO). `edit.delete`
// mirrors the `deleteSelected` shortcut judgment call above (they are
// literally the same dispatch, see `use-app-menu.ts`'s `edit.delete` case).
export const APP_MENU_COMMAND_TO_ACTION_ID: Readonly<Record<AppMenuCommandId, ActionId | null>> = {
  'file.reviewFile': 'project.inspectBundle',
  'file.newPresentation': 'item.create',
  'file.newScene': null,
  'file.newLyric': 'item.create',
  'file.newPlaylist': 'playlist.create',
  'file.newSeparator': 'separator.create',
  'file.newSlide': 'slide.create',
  'file.exportCurrentItem': 'project.exportBundle',
  'file.exportWorkspace': 'project.exportBundle',
  'file.save': 'editor.saveChanges',
  'app.openSettings': 'workbench.openSettings',
  'app.openShortcuts': 'workbench.openSettings',
  'edit.undo': 'edit.undo',
  'edit.redo': 'edit.redo',
  'edit.cut': 'element.cut',
  'edit.copy': 'element.copy',
  'edit.paste': 'element.paste',
  'edit.duplicate': 'element.duplicateSelection',
  'edit.delete': null,
  'edit.clearSelection': 'element.clearSelection',
  'edit.selectAll': 'element.select',
  'view.openCommandPalette': 'commandPalette.open',
  'view.mode.show': 'workbench.setMode',
  'view.mode.stream': 'workbench.setMode',
  'view.mode.deckEditor': 'workbench.setMode',
  'view.mode.overlayEditor': 'workbench.setMode',
  'view.mode.themeEditor': 'workbench.setMode',
  'view.mode.stageEditor': 'workbench.setMode',
  'view.mode.automationEditor': 'workbench.setMode',
  'view.slideBrowser.grid': 'workbench.setSlideBrowserMode',
  'view.slideBrowser.list': 'workbench.setSlideBrowserMode',
  'playback.takeSlide': 'slide.take',
  'playback.previousSlide': 'slide.previous',
  'playback.nextSlide': 'slide.next',
  'playback.clearAllLayers': 'layer.clearAll',
  'playback.toggleAudienceOutput': 'output.setEnabled',
  'playback.toggleStageOutput': 'output.setEnabled',
};
