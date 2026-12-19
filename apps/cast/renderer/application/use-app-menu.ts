import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  FILE_SHORTCUTS, WORKBENCH_MODE_MENU, WORKBENCH_SHORTCUT_MODES, fileCommandEnabled, fileCommandForEvent, getWorkspaceMenu, menuCommandClaimRegistry, menuCommandForEvent,
  runWorkspaceMenuCommand, subscribeWorkspaceMenus,
  type AppMenuCommandId, type AppMenuState, type WorkspaceMenuCommand, type WorkspaceMenuOwner,
} from '@lumacast/commands';
import {
  consumeLiveMenuClaim, getMenuEditableTarget, isMenuScopeIgnored, isReadOnlyEditableTarget,
  noteMenuCommandKeydown, pasteClipboardTextIntoEditable, tryNativeEditCommand,
} from '../utils/menu-editable';
import { useCast } from '../contexts/app-context';
import { AUDIENCE_CHANNEL_ID, STAGE_CHANNEL_ID, useOutputChannelActions, useOutputChannels } from '../contexts/output-channels';
import { useElements } from '../contexts/canvas/canvas-context';
import { useNavigation } from '../contexts/navigation-context';
import { useProjectContent } from '../contexts/use-project-content';
import { useSlides } from '../contexts/slide-context';
import { useWorkbench } from '../contexts/workbench-context';
import { hasClipboardContent } from '../contexts/element/use-element-history';
import { useCommandPalette } from '../contexts/command-palette-context';
import {
  openExportDialog, openWorkspaceExportDialog, runDeckItemShortcut, useBundleImport,
  useDeckBrowser, useDeckShortcutTarget, useLyricEditor,
} from '../features/items';
import { useClearAllOutput } from '../hooks/use-clear-all-output';
import { castApi, guarded } from '@renderer/runtime/cast-gateway';
import { shortcutPanelForTarget } from '../utils/keyboard-shortcut-target';
import { runFocusedMenuCommand, useFocusedMenuCommands, type FocusedMenuCommand } from '../utils/focused-menu-actions';

const EDIT_COMMANDS = new Set<AppMenuCommandId>([
  'edit.undo', 'edit.redo', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.duplicate',
  'edit.delete', 'edit.clearSelection', 'edit.selectAll',
]);
const FOCUSED_COMMANDS = new Set<AppMenuCommandId>([
  'edit.cut', 'edit.copy', 'edit.paste', 'edit.duplicate', 'edit.delete', 'edit.clearSelection', 'edit.selectAll',
]);

function menuFocus() {
  return {
    target: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    textSelected: Boolean(window.getSelection()?.toString()),
    hasClipboard: hasClipboardContent(),
  };
}

function isDialogTarget(target: HTMLElement | null): boolean {
  return Boolean(target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="menubar"], [aria-modal="true"], .browser-interaction-region'));
}

function isMenuDragActive(): boolean {
  return Boolean(document.querySelector('[data-sortable-dragging], [data-source-dragging]'));
}

function allowsFileShortcut(target: HTMLElement | null): boolean {
  if (!target || getMenuEditableTarget(target) || isDialogTarget(target)) return !target;
  const ignored = target.closest('[data-shortcuts-scope="ignore"]');
  if (ignored && !ignored.hasAttribute('data-file-shortcuts')) return false;
  return !target.closest('[data-shortcut-panel="assets"], [data-shortcut-panel="resources"]');
}

export function useAppMenu(): void {
  const [focus, setFocus] = useState(menuFocus);
  const refreshFocus = useCallback(() => {
    const next = menuFocus();
    setFocus((current) => current.target === next.target && current.textSelected === next.textSelected
      && current.hasClipboard === next.hasClipboard ? current : next);
  }, []);
  const cast = useCast();
  const { toggle: toggleOutput } = useOutputChannelActions();
  const outputs = useOutputChannels();
  const isOutputOn = (id: string) => outputs.some(({ channel, status }) => channel.id === id && status.kind !== 'off');
  const audienceOutputEnabled = isOutputOn(AUDIENCE_CHANNEL_ID);
  const hasStageOutput = outputs.some(({ channel }) => channel.id === STAGE_CHANNEL_ID);
  const stageOutputEnabled = isOutputOn(STAGE_CHANNEL_ID);
  const navigation = useNavigation();
  const slides = useSlides();
  const elements = useElements();
  const workbench = useWorkbench();
  const deckBrowser = useDeckBrowser();
  const deckTargets = useDeckShortcutTarget();
  const { openNew: openNewLyric } = useLyricEditor();
  const { actions: { chooseAndReview } } = useBundleImport();
  const content = useProjectContent();
  const { open: openCommandPalette } = useCommandPalette();
  const clearAllOutput = useClearAllOutput();
  const mode = workbench.state.workbenchMode;
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';
  const owner: WorkspaceMenuOwner | null = mode === 'show' || mode === 'settings' ? null : mode;
  const workspace = useSyncExternalStore(subscribeWorkspaceMenus, () => getWorkspaceMenu(owner));
  const panel = shortcutPanelForTarget(focus.target);
  const focusedCommands = useFocusedMenuCommands(focus.target);
  const editable = getMenuEditableTarget(focus.target);
  const blocked = workbench.overlayStack.stack.length > 0 || isDialogTarget(focus.target) || isMenuDragActive();
  const control = focus.target?.closest('button, a[href], input, textarea, select, [role="button"], [role="menuitem"], [role="slider"]');
  const layerSurface = control?.getAttribute('role') === 'button' && control.tagName !== 'BUTTON' && control.closest('[data-layer-id]');
  const childControl = Boolean(control && !layerSurface);
  const canvasFocused = (panel === 'canvas' || panel === 'layers')
    && !childControl && (mode === 'item-editor' || mode === 'overlay-editor' || mode === 'theme-editor' || mode === 'stage-editor');
  const focusedLayerId = panel === 'layers' ? focus.target?.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId : undefined;
  const selectedCanvas = canvasFocused && elements.selectedElementIds.length > 0
    && (!focusedLayerId || elements.selectedElementIds.includes(focusedLayerId));
  const hasWorkspaceCommand = useCallback((command: WorkspaceMenuCommand) => Boolean(workspace?.commands.includes(command)), [workspace]);
  const hasFocusedCommand = useCallback((command: FocusedMenuCommand) => focusedCommands.includes(command), [focusedCommands]);
  const canExportWorkspace = Boolean(content.presentations.length || content.lyrics.length || content.presentationThemes?.length
    || content.lyricThemes?.length || content.overlayThemes?.length || content.overlays?.length
    || content.stages?.length || content.automations?.length);
  const inOtherBin = Boolean(focus.target?.closest('[data-shortcut-panel="assets"], [data-shortcut-panel="resources"]'));
  const canExportCurrentItem = !inOtherBin && (deckTargets === null ? navigation.currentItemRef !== null : deckTargets.length > 0);
  const ownsHistory = mode === 'stream' || Boolean(workspace?.ownsHistory);
  const canUndo = ownsHistory ? hasWorkspaceCommand('edit.undo') : mode !== 'settings' && cast.canUndo;
  const canRedo = ownsHistory ? hasWorkspaceCommand('edit.redo') : mode !== 'settings' && cast.canRedo;
  const undoLabel = (ownsHistory ? workspace?.undoLabel : cast.undoLabel)?.slice(0, 200) ?? null;
  const redoLabel = (ownsHistory ? workspace?.redoLabel : cast.redoLabel)?.slice(0, 200) ?? null;

  const menuState = useMemo<AppMenuState>(() => ({
    workbenchMode: mode,
    slideBrowserMode: deckBrowser.slideBrowserMode,
    hasCurrentPlaylist: navigation.currentPlaylistId !== null,
    hasCurrentItem: navigation.currentItem !== null,
    hasCurrentSlide: slides.currentSlide !== null,
    hasMultipleSlides: slides.slides.length > 1,
    hasEditableSelection: selectedCanvas,
    canUndo: Boolean(editable) || (!blocked && canUndo),
    canRedo: Boolean(editable) || (!blocked && canRedo),
    canCut: Boolean(editable && !isReadOnlyEditableTarget(editable)) || (!blocked && (selectedCanvas || hasFocusedCommand('edit.cut') || hasWorkspaceCommand('edit.cut'))),
    canCopy: Boolean(editable) || (!blocked && (focus.textSelected || selectedCanvas || hasFocusedCommand('edit.copy') || hasWorkspaceCommand('edit.copy'))),
    canPaste: Boolean(editable && !isReadOnlyEditableTarget(editable)) || (!blocked && (
      (canvasFocused && focus.hasClipboard) || hasFocusedCommand('edit.paste') || hasWorkspaceCommand('edit.paste'))),
    hasEditableFocus: Boolean(editable),
    canDuplicate: !blocked && !editable && (selectedCanvas || hasFocusedCommand('edit.duplicate')
      || hasWorkspaceCommand('edit.duplicate') || Boolean(deckTargets?.length)),
    canDelete: !blocked && !editable && (selectedCanvas || hasFocusedCommand('edit.delete') || hasWorkspaceCommand('edit.delete')),
    canClearSelection: !blocked && !editable && (selectedCanvas || hasFocusedCommand('edit.clearSelection') || hasWorkspaceCommand('edit.clearSelection')),
    canSelectAll: !blocked && !editable && ((canvasFocused && elements.effectiveElements.some(
      (element) => !element.payload.locked && element.payload.visible !== false,
    )) || hasFocusedCommand('edit.selectAll') || hasWorkspaceCommand('edit.selectAll')),
    canTakeSlide: mode === 'show' && slides.currentSlide !== null,
    canGoToPreviousSlide: mode === 'show' && slides.currentSlideIndex > 0,
    canGoToNextSlide: mode === 'show' && slides.currentSlideIndex >= 0 && slides.currentSlideIndex < slides.slides.length - 1,
    canExportWorkspace,
    canExportCurrentItem,
    canSave: hasWorkspaceCommand('file.save'),
    canCreateStreamScene: mode === 'stream' && hasWorkspaceCommand('file.newScene'),
    canCreateStreamPlaylist: mode === 'stream' && hasWorkspaceCommand('file.newPlaylist'),
    hasBlockingOverlay: blocked,
    undoLabel: canUndo ? undoLabel : null,
    redoLabel: canRedo ? redoLabel : null,
    audienceOutputEnabled,
    hasStageOutput,
    stageOutputEnabled,
  }), [
    mode, deckBrowser.slideBrowserMode, navigation.currentPlaylistId, navigation.currentItem, slides.currentSlide,
    slides.slides.length, slides.currentSlideIndex, selectedCanvas, editable, blocked, canUndo, canRedo, focus.textSelected,
    focus.hasClipboard, canvasFocused, deckTargets, canExportWorkspace, canExportCurrentItem, elements.effectiveElements,
    undoLabel, redoLabel, audienceOutputEnabled, hasStageOutput, stageOutputEnabled, hasWorkspaceCommand, hasFocusedCommand,
  ]);

  useEffect(() => {
    // focusout fires before the next element becomes active.
    const afterFocus = () => { queueMicrotask(refreshFocus); };
    document.addEventListener('focusin', refreshFocus);
    document.addEventListener('focusout', afterFocus);
    document.addEventListener('selectionchange', refreshFocus);
    window.addEventListener('keyup', refreshFocus);
    window.addEventListener('mouseup', refreshFocus);
    return () => {
      document.removeEventListener('focusin', refreshFocus);
      document.removeEventListener('focusout', afterFocus);
      document.removeEventListener('selectionchange', refreshFocus);
      window.removeEventListener('keyup', refreshFocus);
      window.removeEventListener('mouseup', refreshFocus);
    };
  }, [refreshFocus]);

  useEffect(() => { void castApi.updateAppMenuState(menuState); }, [menuState]);

  const handleMenuCommand = useCallback(async (commandId: AppMenuCommandId, source: 'menu' | 'accelerator') => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const editableTarget = getMenuEditableTarget(active);
    const activePanel = shortcutPanelForTarget(active);
    if (isMenuDragActive()) return;
    const dialogOpen = workbench.overlayStack.stack.length > 0 || isDialogTarget(active);
    if (dialogOpen && (!editableTarget || !EDIT_COMMANDS.has(commandId))) return;
    if (source === 'accelerator' && (editableTarget || (isMenuScopeIgnored(active) && !allowsFileShortcut(active)))) return;
    if (source === 'accelerator' && commandId.startsWith('file.') && !allowsFileShortcut(active)) return;

    if (commandId.startsWith('file.')) {
      if ((editableTarget && source === 'accelerator') || dialogOpen) return;
      const fileCommand = commandId as keyof typeof FILE_SHORTCUTS;
      if (!fileCommandEnabled(fileCommand, menuState)) return;
      if (owner && (mode === 'stream' || commandId === 'file.save')) {
        await runWorkspaceMenuCommand(owner, commandId as WorkspaceMenuCommand);
        return;
      }
      switch (commandId) {
        case 'file.reviewFile': await chooseAndReview(); return;
        case 'file.newPresentation': await navigation.createPresentation(); return;
        case 'file.newLyric': openNewLyric(); return;
        case 'file.newPlaylist': await navigation.createPlaylist(); return;
        case 'file.newSeparator': await navigation.createSeparator(); return;
        case 'file.newSlide': await slides.createSlide(); return;
        case 'file.exportCurrentItem':
          if (deckTargets !== null) { if (deckTargets.length) runDeckItemShortcut('export'); }
          else if (navigation.currentItemRef) openExportDialog([navigation.currentItemRef]);
          return;
        case 'file.exportWorkspace': openWorkspaceExportDialog(); return;
        default: return;
      }
    }

    if (EDIT_COMMANDS.has(commandId)) {
      if (editableTarget) {
        if (commandId === 'edit.paste') await pasteClipboardTextIntoEditable(editableTarget);
        else if (commandId === 'edit.copy') tryNativeEditCommand('copy');
        else if (!isReadOnlyEditableTarget(editableTarget)) {
          const native = { 'edit.undo': 'undo', 'edit.redo': 'redo', 'edit.cut': 'cut', 'edit.delete': 'delete', 'edit.selectAll': 'selectAll' } as const;
          if (commandId in native) tryNativeEditCommand(native[commandId as keyof typeof native]);
        }
        return;
      }
      if (dialogOpen) return;
      if (owner && hasWorkspaceCommand(commandId as WorkspaceMenuCommand)) {
        await runWorkspaceMenuCommand(owner, commandId as WorkspaceMenuCommand);
        return;
      }
      if (commandId === 'edit.undo' || commandId === 'edit.redo') {
        if (ownsHistory || mode === 'settings') return;
        if (commandId === 'edit.undo' && canUndo) await cast.undo();
        if (commandId === 'edit.redo' && canRedo) await cast.redo();
        return;
      }
      if (commandId === 'edit.copy' && window.getSelection()?.toString()) {
        tryNativeEditCommand('copy');
        return;
      }
      if (FOCUSED_COMMANDS.has(commandId) && hasFocusedCommand(commandId as FocusedMenuCommand)) {
        await runFocusedMenuCommand(active, commandId as FocusedMenuCommand);
        return;
      }
      if (commandId === 'edit.duplicate' && deckTargets !== null) {
        if (deckTargets.length) runDeckItemShortcut('duplicate');
        return;
      }
      if (!canvasFocused || activePanel !== panel) return;
      switch (commandId) {
        case 'edit.cut': if (selectedCanvas) { await elements.cutSelection(); refreshFocus(); } return;
        case 'edit.copy': if (selectedCanvas) { elements.copySelection(); refreshFocus(); } return;
        case 'edit.paste': if (focus.hasClipboard) await elements.pasteSelection(); return;
        case 'edit.duplicate': if (selectedCanvas) await elements.duplicateSelection(); return;
        case 'edit.delete': if (selectedCanvas) await elements.deleteSelected(); return;
        case 'edit.clearSelection': if (selectedCanvas) elements.clearSelection(); return;
        case 'edit.selectAll':
          elements.selectElements(elements.effectiveElements.filter((element) => !element.payload.locked && element.payload.visible !== false).map((element) => element.id));
          return;
      }
    }

    const targetMode = WORKBENCH_SHORTCUT_MODES.find((entry) => WORKBENCH_MODE_MENU[entry].commandId === commandId);
    if (targetMode) {
      workbench.actions.setWorkbenchMode(targetMode);
      return;
    }
    switch (commandId) {
      case 'app.openShortcuts':
        workbench.actions.setSettingsTab('shortcuts');
        workbench.actions.setWorkbenchMode('settings');
        return;
      case 'app.openSettings':
        workbench.actions.setWorkbenchMode('settings');
        return;
      case 'view.openCommandPalette': openCommandPalette(); return;
      case 'view.slideBrowser.grid': if (mode === 'show' || mode === 'item-editor') deckBrowser.setSlideBrowserMode('grid'); return;
      case 'view.slideBrowser.list': if (mode === 'show' || mode === 'item-editor') deckBrowser.setSlideBrowserMode('list'); return;
      case 'playback.takeSlide': if (mode === 'show' && slides.currentSlide) slides.takeSlide(); return;
      case 'playback.previousSlide': if (mode === 'show' && slides.currentSlideIndex > 0) slides.goPrev(); return;
      case 'playback.nextSlide': if (mode === 'show' && slides.currentSlideIndex >= 0 && slides.currentSlideIndex < slides.slides.length - 1) slides.goNext(); return;
      case 'playback.clearAllLayers': if (mode === 'show') clearAllOutput(); return;
      case 'playback.toggleAudienceOutput': if (mode === 'show') toggleOutput(AUDIENCE_CHANNEL_ID); return;
      case 'playback.toggleStageOutput': if (mode === 'show' && hasStageOutput) toggleOutput(STAGE_CHANNEL_ID); return;
    }
  }, [
    workbench, menuState, owner, mode, chooseAndReview, navigation, openNewLyric, slides, deckTargets, ownsHistory,
    canUndo, canRedo, cast, canvasFocused, panel, selectedCanvas, elements, focus.hasClipboard, openCommandPalette,
    deckBrowser, clearAllOutput, toggleOutput, hasStageOutput, refreshFocus, hasWorkspaceCommand, hasFocusedCommand,
  ]);

  useEffect(() => {
    function onCapture(event: KeyboardEvent) {
      noteMenuCommandKeydown(event, platform, mode);
      // Claim before local controls can stop propagation or cancel the event.
      const command = menuCommandForEvent(event, platform, mode);
      if (command) menuCommandClaimRegistry.claim(command);
    }
    function onFileShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || blocked || isMenuDragActive() || mode === 'stream' || mode === 'settings') return;
      const command = fileCommandForEvent(event, platform, mode);
      // Editor save is owned by the mounted editor's draft handler.
      if (!command || command === 'file.save' || !fileCommandEnabled(command, menuState)) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!allowsFileShortcut(target)) return;
      event.preventDefault();
      void guarded(FILE_SHORTCUTS[command].label, () => handleMenuCommand(command, 'accelerator'));
    }
    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onFileShortcut);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onFileShortcut);
    };
  }, [handleMenuCommand, menuState, blocked, platform, mode]);

  useEffect(() => castApi.onAppMenuCommand(({ commandId, source }) => {
    if (source === 'accelerator' && consumeLiveMenuClaim(commandId)) return;
    void guarded('Menu command', () => handleMenuCommand(commandId, source));
  }), [handleMenuCommand]);
}
