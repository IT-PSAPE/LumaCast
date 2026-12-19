import { useCallback, useMemo, type ReactNode } from 'react';
import type { ItemRef, ItemType } from '@lumacast/composition';
import { useElements, useRenderScenes } from '../../contexts/canvas/canvas-context';
import { useCreateItem } from '../../features/items';
import { useNavigation } from '../../contexts/navigation-context';
import { useDeckEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { useSlides } from '../../contexts/slide-context';
import { useEditorLeftPanelNav } from '../../features/workbench';
import { useSlideNotesPanel } from '../../features/items';
import { createScreenContext } from '../../contexts/create-screen-context';
import { useEditorSaveShortcut } from '../shared/use-editor-save-shortcut';

// #219 item-model refactor decision D9: there is no merged deckItems array
// on useProjectContent any more (per-type arrays only), so this screen
// builds its own small view-model list — one entry per presentation or lyric
// with its ItemRef attached — purely to drive the item picker below.
// This mirrors the precedent already set by use-app-menu.ts's exportWorkspace
// local concat: a screen-local UI view, not a stored merged-array concept.
interface ItemPickerEntry {
  itemRef: ItemRef;
  title: string;
}

interface ItemEditorScreenContextValue {
  state: {
    currentItem: ReturnType<typeof useNavigation>['currentItem'];
    currentItemRef: ReturnType<typeof useNavigation>['currentItemRef'];
    pickerItems: ItemPickerEntry[];
    slides: ReturnType<typeof useSlides>['slides'];
    currentSlide: ReturnType<typeof useSlides>['currentSlide'];
    currentSlideIndex: ReturnType<typeof useSlides>['currentSlideIndex'];
    browsedLiveSlideId: ReturnType<typeof useSlides>['browsedLiveSlideId'];
    effectiveElements: ReturnType<typeof useElements>['effectiveElements'];
    hasPendingChanges: boolean;
    isPushingChanges: boolean;
    notesPanel: ReturnType<typeof useSlideNotesPanel>;
  };
  actions: {
    openCreateItem: (type: ItemType) => void;
    browseItem: (itemRef: ItemRef) => void;
    setCurrentSlideIndex: (index: number) => void;
    createSlide: () => Promise<void>;
    duplicateSlide: ReturnType<typeof useSlides>['duplicateSlide'];
    deleteSlide: ReturnType<typeof useSlides>['deleteSlide'];
    moveSlide: ReturnType<typeof useSlides>['moveSlide'];
    reorderSlide: ReturnType<typeof useSlides>['reorderSlide'];
    saveChanges: () => Promise<void>;
    getSlideElements: ReturnType<typeof useDeckEditor>['getSlideElements'];
    getThumbnailScene: ReturnType<typeof useRenderScenes>['getThumbnailScene'];
  };
}

const [ItemEditorScreenContextProvider, useItemEditorScreen] = createScreenContext<ItemEditorScreenContextValue>('ItemEditorScreenContext');

export function ItemEditorScreenProvider({ children }: { children: ReactNode }) {
  const { currentItem, currentItemRef, browseItem } = useNavigation();
  const { open: openCreateItem } = useCreateItem();
  const { effectiveElements } = useElements();
  const { getSlideElements, hasPendingChanges, isPushingChanges, pushChanges, canUndo, canRedo, undoDraft, redoDraft } = useDeckEditor();
  const {
    slides,
    currentSlide,
    currentSlideIndex,
    browsedLiveSlideId,
    setCurrentSlideIndex,
    createSlide,
    duplicateSlide,
    deleteSlide,
    moveSlide,
    reorderSlide,
  } = useSlides();
  const { getThumbnailScene, commitProgramScene } = useRenderScenes();
  const notesPanel = useSlideNotesPanel();
  const { presentations, lyrics } = useProjectContent();

  const pickerItems = useMemo<ItemPickerEntry[]>(() => [
    ...presentations.map((item) => ({ itemRef: { type: 'presentation' as const, id: item.id }, title: item.title })),
    ...lyrics.map((item) => ({ itemRef: { type: 'lyric' as const, id: item.id }, title: item.title })),
  ], [presentations, lyrics]);

  useEditorLeftPanelNav({
    items: slides,
    currentId: currentSlide?.id ?? null,
    activate: (_id, index) => setCurrentSlideIndex(index),
  });

  const handleSaveChanges = useCallback(async () => {
    if (!hasPendingChanges) return;
    await pushChanges();
    commitProgramScene();
  }, [commitProgramScene, hasPendingChanges, pushChanges]);
  useEditorSaveShortcut('item-editor', handleSaveChanges, hasPendingChanges, isPushingChanges, { canUndo, canRedo, undoDraft, redoDraft });

  const value = useMemo<ItemEditorScreenContextValue>(() => ({
    state: {
      currentItem,
      currentItemRef,
      pickerItems,
      slides,
      currentSlide,
      currentSlideIndex,
      browsedLiveSlideId,
      effectiveElements,
      hasPendingChanges,
      isPushingChanges,
      notesPanel,
    },
    actions: {
      openCreateItem,
      browseItem,
      setCurrentSlideIndex,
      createSlide,
      duplicateSlide,
      deleteSlide,
      moveSlide,
      reorderSlide,
      saveChanges: handleSaveChanges,
      getSlideElements,
      getThumbnailScene,
    },
  }), [
    browseItem,
    createSlide,
    currentItem,
    currentItemRef,
    currentSlide,
    currentSlideIndex,
    pickerItems,
    deleteSlide,
    duplicateSlide,
    effectiveElements,
    getSlideElements,
    getThumbnailScene,
    handleSaveChanges,
    hasPendingChanges,
    isPushingChanges,
    browsedLiveSlideId,
    moveSlide,
    notesPanel,
    openCreateItem,
    reorderSlide,
    setCurrentSlideIndex,
    slides,
  ]);

  return <ItemEditorScreenContextProvider value={value}>{children}</ItemEditorScreenContextProvider>;
}

export { useItemEditorScreen };
