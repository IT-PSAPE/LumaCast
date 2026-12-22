import { useEffect, useRef } from 'react';
import { SHORTCUTS, WORKBENCH_SHORTCUT_MODES, hasPrimaryModifier, matchesShortcut, menuCommandForEvent, menuCommandClaimRegistry, getWorkspaceMenu, runWorkspaceMenuCommand, type ShortcutActionId, type WorkspaceMenuOwner } from '@lumacast/commands';
import { useCast } from '../contexts/app-context';
import { useSlides } from '../contexts/slide-context';
import { useElements } from '../contexts/canvas/canvas-context';
import { useAgentChat } from '../features/agent';
import { useDeckBrowser } from '../features/items';
import { useClearAllOutput } from '../hooks/use-clear-all-output';
import { useCommandPalette } from '../contexts/command-palette-context';
import { useWorkbench } from '../contexts/workbench-context';
import { castApi } from '../runtime/cast-gateway';
import { controlOwnsShortcutKey, focusShortcutPanel, focusShowSlideBrowser, isContextMenuDeleteTrigger, isControlTarget, shortcutPanelForTarget } from '../utils/keyboard-shortcut-target';

function isEditableTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (target instanceof HTMLInputElement) {
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file'].includes(target.type);
  }
  if (target instanceof HTMLTextAreaElement) return true;
  if (target.isContentEditable) return true;
  return target.closest<HTMLElement>('[contenteditable="true"]') !== null;
}

// Text fields and opted-out regions own all their keys. Buttons and slide
// tiles retain app shortcuts for keys their controls do not use.
function isExcludedTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (isEditableTarget(target)) return true;
  return target.closest('[data-shortcuts-scope="ignore"]') !== null;
}

const TOGGLE_ASSISTANT = SHORTCUTS.find((definition) => definition.id === 'toggleAssistant')!;

export function useKeyboardShortcuts(): void {
  const nudgeBatchRef = useRef<{ key: string; id: string } | null>(null);
  const { setStatusText, undo: globalUndoAction, redo: globalRedoAction } = useCast();
  const { open: openCommandPalette } = useCommandPalette();
  const { slides, activateSlide, takeSlide, goNext, goPrev } = useSlides();
  const { selectedElementId, effectiveElements, selectElements, clearSelection, deleteSelected, nudgeSelection, copySelection, cutSelection, pasteSelection, duplicateSelection, groupSelection, ungroupSelection, undo, redo } = useElements();
  const { setSlideBrowserMode } = useDeckBrowser();
  const { state: { workbenchMode }, actions: { setWorkbenchMode, setSettingsTab }, overlayStack } = useWorkbench();
  const isEditSlideBrowser = workbenchMode === 'item-editor' || workbenchMode === 'overlay-editor' || workbenchMode === 'theme-editor' || workbenchMode === 'stage-editor';
  const editorMenuOwner: WorkspaceMenuOwner | null = isEditSlideBrowser || workbenchMode === 'automation-editor' ? workbenchMode as WorkspaceMenuOwner : null;
  const isShowMode = workbenchMode === 'show';
  // Stream owns its shortcuts, and Settings controls own their activation keys.
  // Neither screen may dispatch shortcuts to the Show project or output.
  const showShortcutsDisabled = workbenchMode === 'stream' || workbenchMode === 'settings' || workbenchMode === 'automation-editor';
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';
  const clearAllOutput = useClearAllOutput();
  const { state: { open: assistantOpen }, actions: { toggle: toggleAssistant } } = useAgentChat();
  // The chat re-renders with every streamed word; the listeners must not.
  const toggleAssistantRef = useRef(toggleAssistant);
  toggleAssistantRef.current = toggleAssistant;

  useEffect(() => { nudgeBatchRef.current = null; }, [selectedElementId, workbenchMode]);

  useEffect(() => {
    const batchFor = (event: KeyboardEvent) => {
      if (!nudgeBatchRef.current || nudgeBatchRef.current.key !== event.key) {
        nudgeBatchRef.current = { key: event.key, id: `nudge:${Date.now()}:${Math.random()}` };
      }
      return nudgeBatchRef.current.id;
    };
    const targetFor = (event: KeyboardEvent) => event.target instanceof HTMLElement ? event.target : null;
    const panelFor = (event: KeyboardEvent) => shortcutPanelForTarget(targetFor(event));
    const canvasFocused = (event: KeyboardEvent) => isEditSlideBrowser && panelFor(event) === 'canvas';
    const validSelection = Boolean(selectedElementId && effectiveElements.some((element) => element.id === selectedElementId));
    const browserFocused = (event: KeyboardEvent) => {
      const target = targetFor(event);
      return isShowMode && panelFor(event) === 'slide-browser'
        && (!isControlTarget(target) || target?.hasAttribute('data-show-slide'));
    };

    function isOwnedKey(event: KeyboardEvent): boolean {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const panelFocusKey = event.key === 'F6' && target?.closest('[data-shortcut-panel]') && !isEditableTarget(target);
      const appNavigationKey = !isEditableTarget(target) && hasPrimaryModifier(event, platform)
        && !event.altKey && (event.key.toLowerCase() === 'z' || (!event.shiftKey
          && (/^[1-7]$/.test(event.key) || event.key === '/' || event.key === ',' || event.key.toLowerCase() === 'k')));
      return event.isComposing || event.key === 'Dead' || event.getModifierState?.('AltGraph')
        || document.querySelector('[data-sortable-dragging]') !== null
        || (isExcludedTarget(target) && !panelFocusKey && !appNavigationKey)
        || controlOwnsShortcutKey(event, target) || overlayStack.stack.length > 0;
    }

    // The chat is an overlay whose text field usually has focus, so its own key
    // has to work there and in any other field. A dialog in front still blocks it.
    function isAssistantKey(event: KeyboardEvent): boolean {
      return !event.repeat && !event.isComposing && matchesShortcut(event, TOGGLE_ASSISTANT, platform) !== false
        && overlayStack.stack.length <= (assistantOpen ? 1 : 0);
    }

    function claimMenuCommand(event: KeyboardEvent) {
      const menuCommand = menuCommandForEvent(event, platform, workbenchMode);
      if (menuCommand) menuCommandClaimRegistry.claim(menuCommand);
    }

    function onKeyDownCapture(event: KeyboardEvent) {
      if (nudgeBatchRef.current && event.key !== nudgeBatchRef.current.key) nudgeBatchRef.current = null;
      // Some controls stop propagation. Claim the native accelerator before
      // their handlers run so a menu echo cannot act on the slide underneath.
      const command = menuCommandForEvent(event, platform, workbenchMode);
      if (command?.startsWith('edit.') || isOwnedKey(event) || isContextMenuDeleteTrigger(event)) claimMenuCommand(event);
    }

    function onKeyDown(event: KeyboardEvent) {
      // A component that already consumed this key owns it. Overlays listen on
      // `document`, which runs before this `window` listener, so without this
      // guard Escape would close the topmost dialog *and* clear the canvas
      // selection behind it from the same keypress.
      if (event.defaultPrevented) {
        // Local controls can consume a key before it reaches this listener.
        // The native menu can still send its matching accelerator command.
        claimMenuCommand(event);
        return;
      }

      // Editable surfaces, scope-ignored regions, and open modal overlays are
      // out of scope for the app-level dispatcher. The browser owns editing
      // chords in editable fields (rich-text copy, caret paste, per-field undo
      // history), so we never preventDefault or mirror the clipboard through
      // IPC here. We do claim the parallel native-menu command so the
      // duplicate macOS menu IPC is dropped instead of falling through to a
      // canvas/app action underneath.
      // Activation and navigation belong to the focused control. Leave the
      // event untouched for its native default or local keyboard handler, and
      // claim any parallel native-menu accelerator.
      if (isOwnedKey(event) && !isAssistantKey(event)) return;

      if (canvasFocused(event) && !event.repeat && hasPrimaryModifier(event, platform)
        && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'a') {
        selectElements(effectiveElements.filter((element) => !element.payload.locked && element.payload.visible !== false).map((element) => element.id));
        event.preventDefault();
        return;
      }

      // A loaded editor explicitly gives history back to Cast after a save.
      // Never infer this from a disabled or empty draft command.
      const workspace = getWorkspaceMenu(editorMenuOwner);
      const committed = workspace?.ownsHistory === false;
      const handlers: Record<ShortcutActionId, (event: KeyboardEvent, payload?: string) => boolean> = {
        copySelection: () => { copySelection(); return true; },
        cutSelection: () => { void cutSelection().catch(() => undefined); return true; },
        pasteSelection: () => { void pasteSelection().catch(() => undefined); return true; },
        duplicateSelection: () => { void duplicateSelection().catch(() => undefined); return true; },
        groupSelection: () => { void groupSelection().catch(() => undefined); return true; },
        ungroupSelection: () => { void ungroupSelection().catch(() => undefined); return true; },
        undo: () => { void undo().catch(() => undefined); return true; },
        redo: () => { void redo().catch(() => undefined); return true; },
        globalUndo: () => {
          if (editorMenuOwner && !committed) void runWorkspaceMenuCommand(editorMenuOwner, 'edit.undo').catch(() => undefined);
          else void globalUndoAction().catch(() => undefined);
          return true;
        },
        globalRedo: () => {
          if (editorMenuOwner && !committed) void runWorkspaceMenuCommand(editorMenuOwner, 'edit.redo').catch(() => undefined);
          else void globalRedoAction().catch(() => undefined);
          return true;
        },
        openCommandPalette: () => { openCommandPalette(); return true; },
        openSettings: () => { setWorkbenchMode('settings'); return true; },
        toggleAssistant: () => { toggleAssistantRef.current(); return true; },
        openShortcuts: () => { setSettingsTab('shortcuts'); setWorkbenchMode('settings'); return true; },
        switchWorkbenchMode: (_event, digit) => {
          const mode = WORKBENCH_SHORTCUT_MODES[Number(digit) - 1];
          if (!mode) return false;
          setWorkbenchMode(mode);
          return true;
        },
        focusNextPanel: (e) => focusShortcutPanel(e.shiftKey),
        setSlideBrowserMode: (_event, digit) => {
          switch (digit) {
            case '1':
              setSlideBrowserMode('grid');
              setStatusText('View: Grid');
              return true;
            case '2':
              setSlideBrowserMode('list');
              setStatusText('View: List');
              return true;
            default:
              return false;
          }
        },
        takeSlide: (e) => { if (!browserFocused(e)) return false; takeSlide(); return true; },
        clearAllLayers: (e) => {
          if (!isShowMode || isControlTarget(targetFor(e)) || (panelFor(e) && panelFor(e) !== 'slide-browser')) return false;
          clearAllOutput(); return true;
        },
        deleteSelected: () => {
          if (validSelection) { void deleteSelected().catch(() => undefined); return true; }
          return false;
        },
        clearSelection: () => { clearSelection(); return true; },
        nudgeOrGoNext: (e) => {
          if (canvasFocused(e)) {
            // nudgeSelection → updateElementsBatch rejects when an element no
            // longer exists (#214); mutatePatch has already reported the
            // failure, so absorb the rethrow here.
            if (validSelection) { void nudgeSelection(e.shiftKey ? 10 : 1, 0, batchFor(e)).catch(() => undefined); return true; }
            return false;
          }
          // goNext already decides armed-advance vs browse-only — the menu
          // command (use-app-menu.ts) shares the same decision by calling the
          // same context method.
          if (!browserFocused(e) || e.shiftKey || e.repeat) return false;
          goNext();
          return true;
        },
        nudgeOrGoPrev: (e) => {
          if (canvasFocused(e)) {
            // See nudgeOrGoNext: same race, same absorption.
            if (validSelection) { void nudgeSelection(e.shiftKey ? -10 : -1, 0, batchFor(e)).catch(() => undefined); return true; }
            return false;
          }
          if (!browserFocused(e) || e.shiftKey || e.repeat) return false;
          goPrev();
          return true;
        },
        nudgeUp: (e) => { void nudgeSelection(0, e.shiftKey ? -10 : -1, batchFor(e)).catch(() => undefined); return true; },
        nudgeDown: (e) => { void nudgeSelection(0, e.shiftKey ? 10 : 1, batchFor(e)).catch(() => undefined); return true; },
        activateSlide: (_event, digit) => {
          if (!browserFocused(_event)) return false;
          const jumpTo = Number(digit) - 1;
          if (jumpTo < slides.length) { activateSlide(jumpTo); return true; }
          return false;
        },
      };

      for (const def of SHORTCUTS) {
        const automationHistory = workbenchMode === 'automation-editor' && workspace
          && (def.id === 'globalUndo' || def.id === 'globalRedo');
        if (committed && (def.id === 'undo' || def.id === 'redo')) continue;
        if (showShortcutsDisabled && !automationHistory && !['openCommandPalette', 'openSettings', 'openShortcuts', 'toggleAssistant', 'switchWorkbenchMode', 'focusNextPanel'].includes(def.id)) continue;
        if (def.context === 'editSlideBrowser' && !canvasFocused(event)) continue;
        if (def.context === 'editWithSelection' && !(canvasFocused(event) && validSelection)) continue;
        if (def.id === 'copySelection' && !validSelection) continue;
        if (def.id === 'deleteSelected' && !(canvasFocused(event) && validSelection)) continue;
        if (def.id === 'clearSelection' && !canvasFocused(event)) continue;
        if (def.id === 'setSlideBrowserMode' && panelFor(event) !== 'slide-browser') continue;
        if (event.repeat && !['nudgeOrGoNext', 'nudgeOrGoPrev', 'nudgeUp', 'nudgeDown'].includes(def.id)) continue;
        const match = matchesShortcut(event, def, platform);
        if (!match) continue;
        const acted = handlers[def.id](event, typeof match === 'string' ? match : undefined);
        if (acted) {
          if (isShowMode && event.target instanceof HTMLElement
            && ['nudgeOrGoNext', 'nudgeOrGoPrev', 'activateSlide', 'setSlideBrowserMode'].includes(def.id)) {
            focusShowSlideBrowser(event.target);
          }
          menuCommandClaimRegistry.claimForShortcut(def.id);
          claimMenuCommand(event);
          event.preventDefault();
          return;
        }
      }

      // The focused panel declined this command. Suppress a matching native
      // accelerator so it cannot act on a hidden canvas or slide selection.
      const menuCommand = menuCommandForEvent(event, platform, workbenchMode);
      if (menuCommand && (menuCommand.startsWith('edit.') || menuCommand.startsWith('playback.'))) {
        menuCommandClaimRegistry.claim(menuCommand);
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      if (nudgeBatchRef.current?.key === event.key) nudgeBatchRef.current = null;
    }
    function cancelNudge() { nudgeBatchRef.current = null; }

    window.addEventListener('keydown', onKeyDownCapture, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', cancelNudge);
    return () => {
      window.removeEventListener('keydown', onKeyDownCapture, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', cancelNudge);
    };
  }, [workbenchMode, editorMenuOwner, isEditSlideBrowser, isShowMode, showShortcutsDisabled, platform, overlayStack, assistantOpen, slides.length, selectedElementId, effectiveElements, selectElements, activateSlide, takeSlide, clearAllOutput, goNext, goPrev, clearSelection, deleteSelected, setSlideBrowserMode, setStatusText, nudgeSelection, copySelection, cutSelection, pasteSelection, duplicateSelection, groupSelection, ungroupSelection, undo, redo, globalUndoAction, globalRedoAction, openCommandPalette, setSettingsTab, setWorkbenchMode]);
}
