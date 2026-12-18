import { useCallback, useEffect, useMemo, useState } from 'react';
import { FILE_SHORTCUTS, fileCommandEnabled, fileCommandForEvent, menuCommandClaimRegistry, type AppMenuCommandId, type AppMenuState } from '@lumacast/commands';
import {
  consumeLiveMenuClaim,
  getMenuEditableTarget,
  isMenuScopeIgnored,
  isReadOnlyEditableTarget,
  noteMenuCommandKeydown,
  pasteClipboardTextIntoEditable,
  tryNativeEditCommand,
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
import { useDeckBrowser, useLyricEditor } from '../features/items';
import { useClearAllOutput } from '../hooks/use-clear-all-output';
import { castApi, guarded } from '@renderer/runtime/cast-gateway';

/** Commands that act on Show's slides or selection. */
const SHOW_MENU_COMMANDS: ReadonlySet<AppMenuCommandId> = new Set<AppMenuCommandId>([
  'edit.undo', 'edit.redo', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.duplicate', 'edit.delete', 'edit.clearSelection',
  'playback.takeSlide', 'playback.previousSlide', 'playback.nextSlide', 'playback.clearAllLayers',
]);

function hasEditableFocus(): boolean {
  return getMenuEditableTarget(document.activeElement as HTMLElement | null) !== null;
}

export function useAppMenu(): void {
  // A boolean, not a change counter. This hook sits at the shell root, so
  // every state it sets re-renders the whole app; focus moves usually land
  // on the same answer and React bails out. The counter it replaces
  // re-rendered everything on each focusin/focusout/selectionchange/mouseup
  // — one full app render per keystroke — which is what made Settings crawl
  // once a 400-model catalog was on screen.
  const [isEditableTargetFocused, setEditableTargetFocused] = useState(hasEditableFocus);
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
  const { openNew: openNewLyric } = useLyricEditor();
  const { presentations, lyrics } = useProjectContent();
  const { open: openCommandPalette } = useCommandPalette();
  const clearAllOutput = useClearAllOutput();

  const overlayOpen = workbench.overlayStack.stack.length > 0;
  const isEditWorkbench = workbench.state.workbenchMode === 'item-editor'
    || workbench.state.workbenchMode === 'overlay-editor'
    || workbench.state.workbenchMode === 'theme-editor'
    || workbench.state.workbenchMode === 'stage-editor';
  const isShowWorkbench = workbench.state.workbenchMode === 'show';
  // Stream and Settings must not dispatch commands to Show's slides.
  const showCommandsDisabled = workbench.state.workbenchMode === 'stream' || workbench.state.workbenchMode === 'settings';
  const hasElementSelection = elements.selectedElementIds.length > 0;
  const itemCount = presentations.length + lyrics.length;

  const menuState = useMemo<AppMenuState>(() => ({
    workbenchMode: workbench.state.workbenchMode,
    slideBrowserMode: deckBrowser.slideBrowserMode,
    hasCurrentPlaylist: navigation.currentPlaylistId !== null,
    hasCurrentItem: navigation.currentItem !== null,
    hasCurrentSlide: slides.currentSlide !== null,
    hasMultipleSlides: slides.slides.length > 1,
    hasEditableSelection: hasElementSelection,
    canUndo: showCommandsDisabled ? isEditableTargetFocused : cast.canUndo || (isEditWorkbench && hasElementSelection) || isEditableTargetFocused,
    canRedo: showCommandsDisabled ? isEditableTargetFocused : cast.canRedo || isEditableTargetFocused,
    canCut: isEditableTargetFocused || (isEditWorkbench && hasElementSelection),
    // Always allow Copy: Electron disables menu accelerators when this is
    // false, so gating it on focus would suppress Cmd+C for plain DOM text
    // selections (e.g. selecting text in a panel label). The handler decides
    // what to copy at fire time.
    canCopy: true,
    canPaste: isEditableTargetFocused || (isEditWorkbench && hasClipboardContent()),
    // Flips the Edit menu to native roles while typing; see AppMenuState.
    hasEditableFocus: isEditableTargetFocused,
    canDuplicate: isEditWorkbench && hasElementSelection,
    canDelete: isEditableTargetFocused
      || (isEditWorkbench && hasElementSelection)
      || ((isEditWorkbench || isShowWorkbench) && slides.currentSlide !== null),
    canClearSelection: isEditWorkbench && hasElementSelection,
    canTakeSlide: !showCommandsDisabled && slides.currentSlide !== null,
    canGoToPreviousSlide: !showCommandsDisabled && slides.currentSlideIndex > 0,
    canGoToNextSlide: !showCommandsDisabled && slides.currentSlideIndex >= 0 && slides.currentSlideIndex < slides.slides.length - 1,
    canExportWorkspace: itemCount > 0,
    audienceOutputEnabled,
    hasStageOutput,
    stageOutputEnabled,
  }), [
    audienceOutputEnabled,
    cast.canRedo,
    cast.canUndo,
    deckBrowser.slideBrowserMode,
    itemCount,
    hasElementSelection,
    hasStageOutput,
    isEditWorkbench,
    isShowWorkbench,
    showCommandsDisabled,
    isEditableTargetFocused,
    navigation.currentItem,
    navigation.currentPlaylistId,
    slides.currentSlide,
    slides.currentSlideIndex,
    slides.slides.length,
    stageOutputEnabled,
    workbench.state.workbenchMode,
  ]);

  // Only focus moves can change which element is active; the menu state
  // reads nothing from the text selection (Copy is always enabled and decides
  // what to copy at fire time), so selectionchange/mouseup are not observed.
  useEffect(() => {
    const refresh = () => { setEditableTargetFocused(hasEditableFocus()); };
    document.addEventListener('focusin', refresh);
    document.addEventListener('focusout', refresh);
    return () => {
      document.removeEventListener('focusin', refresh);
      document.removeEventListener('focusout', refresh);
    };
  }, []);

  useEffect(() => {
    void castApi.updateAppMenuState(menuState);
  }, [menuState]);

  const exportCurrentItem = useCallback(async () => {
    if (!navigation.currentItemRef || !navigation.currentItem) return;
    const filePath = await castApi.chooseBundleExportPath(navigation.currentItem.title);
    if (!filePath) return;
    const result = await castApi.exportBundle([navigation.currentItemRef.id], filePath);
    cast.setStatusText(`Exported ${result.itemCount} item${result.itemCount === 1 ? '' : 's'}.`);
  }, [cast, navigation.currentItem, navigation.currentItemRef]);

  const exportWorkspace = useCallback(async () => {
    if (itemCount === 0) return;
    const filePath = await castApi.chooseBundleExportPath('cast-workspace');
    if (!filePath) return;
    const allItemIds = [...presentations, ...lyrics].map((item) => item.id);
    const result = await castApi.exportBundle(
      allItemIds,
      filePath,
      { includeAllThemes: true, includeOverlays: true, includeStages: true },
    );
    cast.setStatusText(`Exported ${result.itemCount} item${result.itemCount === 1 ? '' : 's'} plus workspace assets.`);
  }, [cast, itemCount, lyrics, presentations]);

  const handleMenuCommand = useCallback(async (commandId: AppMenuCommandId) => {
    // Fire-time focus snapshot: a focused editable field owns its edit
    // commands even when the native execCommand reports failure, and an
    // open modal overlay or scope-ignored region owns everything except
    // text edits on text fields. File/settings/view commands are never
    // blocked here.
    const activeElement = document.activeElement as HTMLElement | null;
    const editableTarget = getMenuEditableTarget(activeElement);
    const outOfScope = isMenuScopeIgnored(activeElement) || overlayOpen;
    // Text fields retain native editing. Playback and selection commands never reach Show from these screens,
    // including when a non-text input has focus or a native accelerator echoes a keydown.
    if (showCommandsDisabled && SHOW_MENU_COMMANDS.has(commandId)
      && (!editableTarget || commandId.startsWith('playback.') || commandId === 'edit.clearSelection')) {
      if (commandId === 'edit.copy') tryNativeEditCommand('copy');
      return;
    }
    switch (commandId) {
      case 'file.newPresentation':
        await navigation.createPresentation();
        return;
      case 'file.newLyric':
        openNewLyric();
        return;
      case 'file.newPlaylist':
        await navigation.createPlaylist();
        return;
      case 'file.newSeparator':
        await navigation.createSeparator();
        return;
      case 'file.newSlide':
        await slides.createSlide();
        return;
      case 'file.exportCurrentItem':
        await exportCurrentItem();
        return;
      case 'file.exportWorkspace':
        await exportWorkspace();
        return;
      case 'app.openSettings':
      case 'view.mode.settings':
        workbench.actions.setWorkbenchMode('settings');
        return;
      case 'edit.undo':
        // An editable target owns undo even when native execCommand fails:
        // falling through would replay global history behind the field's
        // own undo stack. A modal/scope region without an editable target
        // swallows the command so nothing underneath is undone.
        if (editableTarget) {
          if (!isReadOnlyEditableTarget(editableTarget)) tryNativeEditCommand('undo');
          return;
        }
        if (outOfScope) return;
        if (isEditWorkbench) {
          // elements.undo → applySnapshot → updateElementsBatch rejects when an
          // element no longer exists (#214), which an undo can race with a
          // concurrent delete. mutatePatch has already reported the failure, so
          // absorb the rethrow here.
          await elements.undo().catch(() => undefined);
          return;
        }
        await cast.undo();
        return;
      case 'edit.redo':
        if (editableTarget) {
          if (!isReadOnlyEditableTarget(editableTarget)) tryNativeEditCommand('redo');
          return;
        }
        if (outOfScope) return;
        if (isEditWorkbench) {
          // See edit.undo above: same race, same absorption.
          await elements.redo().catch(() => undefined);
          return;
        }
        await cast.redo();
        return;
      case 'edit.cut':
        if (editableTarget) {
          if (!isReadOnlyEditableTarget(editableTarget)) tryNativeEditCommand('cut');
          return;
        }
        if (outOfScope) return;
        await elements.cutSelection();
        return;
      case 'edit.copy':
        // Copy is broader than the other edit commands: a plain DOM
        // selection (e.g. selecting label text in a panel) is copyable even
        // when nothing editable has focus. Run execCommand directly so that
        // selection gets copied; when it reports nothing copied, an
        // editable target or an out-of-scope region still owns the command
        // and only the plain canvas case falls through to element copy.
        if (tryNativeEditCommand('copy')) return;
        if (editableTarget || outOfScope) return;
        elements.copySelection();
        return;
      case 'edit.paste':
        // Editable paste never reaches canvas state: native paste first,
        // then the async clipboard-read/insert fallback (a no-op on
        // read-only fields and on clipboard errors or focus changes).
        if (editableTarget) {
          await pasteClipboardTextIntoEditable(editableTarget);
          return;
        }
        if (outOfScope) return;
        await elements.pasteSelection();
        return;
      case 'edit.duplicate':
        // Duplicate has no text-field meaning; a focused field or an
        // out-of-scope region blocks the canvas duplicate underneath.
        if (editableTarget || outOfScope) return;
        await elements.duplicateSelection();
        return;
      case 'edit.delete':
        // Like undo: an editable target owns delete even when native
        // execCommand fails, so canvas/slide deletion never fires while
        // typing. Read-only fields swallow the command untouched.
        if (editableTarget) {
          if (!isReadOnlyEditableTarget(editableTarget)) tryNativeEditCommand('delete');
          return;
        }
        if (outOfScope) return;
        if (elements.selectedElementId) {
          await elements.deleteSelected();
          return;
        }
        if (slides.currentSlide) {
          await slides.deleteSlide(slides.currentSlide.id);
        }
        return;
      case 'edit.clearSelection':
        if (outOfScope) return;
        elements.clearSelection();
        return;
      case 'view.openCommandPalette':
        openCommandPalette();
        return;
      case 'view.mode.show':
        workbench.actions.setWorkbenchMode('show');
        return;
      case 'view.mode.stream':
        workbench.actions.setWorkbenchMode('stream');
        return;
      case 'view.mode.deckEditor':
        workbench.actions.setWorkbenchMode('item-editor');
        return;
      case 'view.mode.overlayEditor':
        workbench.actions.setWorkbenchMode('overlay-editor');
        return;
      case 'view.mode.themeEditor':
        workbench.actions.setWorkbenchMode('theme-editor');
        return;
      case 'view.mode.stageEditor':
        workbench.actions.setWorkbenchMode('stage-editor');
        return;
      case 'view.mode.automationEditor':
        workbench.actions.setWorkbenchMode('automation-editor');
        return;
      case 'view.slideBrowser.grid':
        deckBrowser.setSlideBrowserMode('grid');
        return;
      case 'view.slideBrowser.list':
        deckBrowser.setSlideBrowserMode('list');
        return;
      case 'playback.takeSlide':
        // Playback commands fire underneath modal overlays and
        // scope-ignored regions via native accelerators; swallow them
        // there. A merely focused text field does not block an explicit
        // playback click.
        if (outOfScope) return;
        slides.takeSlide();
        return;
      case 'playback.previousSlide':
        if (outOfScope) return;
        slides.goPrev();
        return;
      case 'playback.nextSlide':
        if (outOfScope) return;
        slides.goNext();
        return;
      case 'playback.clearAllLayers':
        if (outOfScope) return;
        clearAllOutput();
        return;
      case 'playback.toggleAudienceOutput':
        if (outOfScope) return;
        toggleOutput(AUDIENCE_CHANNEL_ID);
        return;
      case 'playback.toggleStageOutput':
        if (outOfScope) return;
        toggleOutput(STAGE_CHANNEL_ID);
        return;
    }
  }, [cast, clearAllOutput, deckBrowser, elements, exportCurrentItem, exportWorkspace, isEditWorkbench, showCommandsDisabled, navigation, openCommandPalette, openNewLyric, overlayOpen, slides, toggleOutput, workbench.actions]);

  useEffect(() => {
    function onCapture(event: KeyboardEvent) {
      noteMenuCommandKeydown(event);
      // Claim even cancelled or locally consumed keys. macOS can still send
      // a native menu command when registerAccelerator is false.
      const command = fileCommandForEvent(event);
      if (command) menuCommandClaimRegistry.claim(command);
    }

    function onFileShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || overlayOpen || showCommandsDisabled) return;
      const command = fileCommandForEvent(event);
      if (!command || !fileCommandEnabled(command, menuState)) return;
      if (castApi.platform === 'darwin' ? !event.metaKey : !event.ctrlKey) return;
      if (getMenuEditableTarget(event.target)) return;
      // A playlist or Deck row can export the item it just opened without
      // enabling Show's playback and deletion keys in the surrounding bin.
      const ignored = event.target instanceof Element ? event.target.closest('[data-shortcuts-scope="ignore"]') : null;
      if (ignored && !ignored.hasAttribute('data-file-shortcuts')) return;
      event.preventDefault();
      void guarded(FILE_SHORTCUTS[command].label, () => handleMenuCommand(command));
    }

    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onFileShortcut);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onFileShortcut);
    };
  }, [handleMenuCommand, menuState, overlayOpen, showCommandsDisabled]);

  useEffect(() => {
    return castApi.onAppMenuCommand((commandId) => {
      if (consumeLiveMenuClaim(commandId)) return;
      void handleMenuCommand(commandId);
    });
  }, [handleMenuCommand]);
}
