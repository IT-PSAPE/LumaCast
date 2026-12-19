// Workbench, navigation/selection, element-editing and history actions (renderer).
// Assembled with the other domains into `ACTION_METADATA` in `./action-registry`.
import { defineActions } from './actions';

export const EDITOR_ACTION_METADATA = defineActions('renderer', {
  // --- Workbench (renderer) ---
  'workbench.setMode': {
    title: 'Set workbench mode',
    description: 'Switches the main workbench view (show, stream, item editor, overlay editor, theme editor, stage editor, automation editor, or settings). Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'workbench.openSettings': {
    title: 'Open settings',
    description: 'Switches the workbench to the settings view. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'workbench.togglePanel': {
    title: 'Toggle panel',
    description: 'Shows or hides a named workbench side panel. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'workbench.setSlideBrowserMode': {
    title: 'Set slide browser mode',
    description: 'Switches the slide browser between grid and list view. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'workbench.setProgramMode': {
    title: 'Set program mode',
    description: 'Switches how the program/preview area is laid out in the workbench. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'commandPalette.open': {
    title: 'Open command palette',
    description: 'Opens the in-app command palette. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'lyricEditor.open': {
    title: 'Open lyric editor',
    description: 'Opens the lyric text editor for a lyric item. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'editor.saveChanges': {
    title: 'Save editor changes',
    description: 'Commits pending in-editor text changes (e.g. an open lyric or rich-text edit) to project state. Reversible through undo.',
    risk: 'write',
  },
  // --- Navigation/selection (renderer) ---
  'navigation.selectPlaylist': {
    title: 'Select playlist',
    description: 'Changes which playlist is current in the navigation UI. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'navigation.selectPlaylistEntry': {
    title: 'Select playlist entry',
    description: 'Changes which row within the current playlist is selected in the navigation UI, loading its item. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'navigation.browseItem': {
    title: 'Browse item',
    description: 'Opens a presentation or lyric in the editor outside of any playlist context (e.g. from a search result). Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  // --- Element editing (renderer) ---
  'element.select': {
    title: 'Select element',
    description: 'Changes which single element on the current slide is selected in the editor. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'element.selectMany': {
    title: 'Select elements',
    description: 'Selects multiple elements on the current slide at once (e.g. a marquee or shift-click selection). Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'element.clearSelection': {
    title: 'Clear element selection',
    description: 'Deselects every currently selected element on the canvas. Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'element.copy': {
    title: 'Copy selection',
    description: 'Copies the currently selected element(s) to the in-app clipboard for pasting elsewhere. Requires a non-empty selection.',
    risk: 'write',
  },
  'element.cut': {
    title: 'Cut selection',
    description: 'Copies the currently selected element(s) to the in-app clipboard and deletes them from the slide. Requires a non-empty selection; returns the snapshot patch with the deletion.',
    risk: 'write',
  },
  'element.paste': {
    title: 'Paste selection',
    description: 'Pastes previously copied or cut element(s) onto the current slide. Requires the in-app clipboard to hold elements; returns the snapshot patch with the new elements.',
    risk: 'write',
  },
  'element.duplicateSelection': {
    title: 'Duplicate selection',
    description: 'Creates a copy of the currently selected element(s) on the same slide, offset from the originals. Requires a non-empty selection; returns the snapshot patch with the new elements.',
    risk: 'write',
  },
  'element.nudge': {
    title: 'Nudge selection',
    description: 'Moves the currently selected element(s) by a small fixed offset in one direction. Requires a non-empty selection; returns the snapshot patch with the new positions.',
    risk: 'write',
  },
  'element.bringToFront': {
    title: 'Bring element to front',
    description: 'Moves the selected element to the top of its slide’s stacking order. Requires a single selected element; returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'element.sendToBack': {
    title: 'Send element to back',
    description: 'Moves the selected element to the bottom of its slide’s stacking order. Requires a single selected element; returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'element.bringForward': {
    title: 'Bring element forward',
    description: 'Moves the selected element one step up in its slide’s stacking order. Requires a single selected element; returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'element.sendBackward': {
    title: 'Send element backward',
    description: 'Moves the selected element one step down in its slide’s stacking order. Requires a single selected element; returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'element.toggleVisibility': {
    title: 'Toggle element visibility',
    description: 'Shows or hides a single element on its slide. A hidden element is not rendered on output either, so this can change what is on the live slide the next time it is shown. Returns the snapshot patch with the flag.',
    risk: 'write',
  },
  'element.toggleLock': {
    title: 'Toggle element lock',
    description: 'Locks or unlocks a single element against further editing on the canvas (selection and drag are blocked while locked). Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'element.rename': {
    title: 'Rename element',
    description: 'Sets a single element’s display name shown in the layers panel. Purely cosmetic; does not affect what is live.',
    risk: 'write',
  },
  // --- History (renderer) ---
  'edit.undo': {
    title: 'Undo',
    description: 'Reverts the most recent undoable change. No-op if there is nothing to undo.',
    risk: 'write',
  },
  'edit.redo': {
    title: 'Redo',
    description: 'Re-applies the most recently undone change. No-op if there is nothing to redo.',
    risk: 'write',
  },
});
