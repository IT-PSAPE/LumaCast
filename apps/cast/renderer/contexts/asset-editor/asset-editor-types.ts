import type { Id } from '@lumacast/kernel';
import type { ItemRef, ItemType, Overlay, SlideElement, Stage, ThemeOwnerType } from '@lumacast/composition';
import type { EditorThemeSource } from '@lumacast/canvas';
import type { OverlayUpdateInput, StageUpdateInput } from '@lumacast/protocol';
import type { ThemeDraftInput } from './use-theme-family';
import type { useCast } from '../app-context';

export type MutatePatch = ReturnType<typeof useCast>['mutatePatch'];
export type SetStatusText = ReturnType<typeof useCast>['setStatusText'];

export interface DraftHistory {
  canUndo: boolean;
  canRedo: boolean;
  undoDraft: () => void;
  redoDraft: () => void;
  withHistoryBatch: <T>(batchId: string | undefined, action: () => T) => T;
}

// Where elements are replaced, `from` is what the new ones were built from. An
// element missing from both was added by someone else, not removed here.

export type ThemeApplyTarget =
  | { type: 'item'; itemRef: ItemRef }
  | { type: 'overlay'; overlayId: Id };

export interface ThemeEditorValue extends DraftHistory {
  themeType: ThemeOwnerType;
  setThemeType: (themeType: ThemeOwnerType) => void;
  themes: EditorThemeSource[];
  /** Every family's themes, for consumers that render all families at once. */
  themesByType: Record<ThemeOwnerType, EditorThemeSource[]>;
  currentThemeId: Id | null;
  currentTheme: EditorThemeSource | null;
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  nameFocusRequest: number;
  setCurrentThemeId: (themeId: Id | null) => void;
  openThemeEditor: (themeType: ThemeOwnerType, themeId: Id) => void;
  updateThemeDraft: (input: ThemeDraftInput, from?: SlideElement[]) => void;
  replaceThemeElements: (elements: SlideElement[], from: SlideElement[]) => void;
  createTheme: (themeType: ThemeOwnerType) => void;
  applyThemeToTarget: (themeId: Id, target: ThemeApplyTarget) => Promise<void>;
  resolveThemeIdForMutation: (themeId: Id) => Promise<Id>;
  detachThemeFromItem: (itemRef: ItemRef) => Promise<void>;
  /**
   * @deprecated Manual sync is unnecessary — linked slides resolve the
   * current theme live at read time. Kept for RPC compat only.
   */
  syncLinkedItems: (themeId: Id, itemType: ItemType) => Promise<void>;
  deleteTheme: (themeId: Id) => void;
  duplicateTheme: (themeId: Id) => void;
  renameTheme: (themeId: Id, name: string) => void;
  /**
   * Persists a drag-reorder of the theme list for the owning family. Unlike the
   * staged create/rename/delete actions this writes through immediately —
   * `pushChanges` has no vocabulary for position, so a staged-only reorder
   * would be discarded the moment the buffer cleared.
   */
  reorderTheme: (themeId: Id, newOrder: number) => Promise<void>;
  requestNameFocus: (themeId: Id) => void;
  pushChanges: () => Promise<Id | null>;
}

export interface OverlayEditorValue extends DraftHistory {
  overlays: Overlay[];
  currentOverlayId: Id | null;
  currentOverlay: Overlay | null;
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  nameFocusRequest: number;
  setCurrentOverlayId: (overlayId: Id | null) => void;
  updateOverlayDraft: (input: OverlayUpdateInput, from?: SlideElement[]) => void;
  createOverlay: () => Promise<void>;
  duplicateOverlay: (overlayId: Id) => void;
  deleteCurrentOverlay: () => Promise<void>;
  deleteOverlay: (overlayId: Id) => Promise<void>;
  /** Persists a drag-reorder of the overlay list (writes through — see reorderTheme). */
  reorderOverlay: (overlayId: Id, newOrder: number) => Promise<void>;
  requestNameFocus: (overlayId: Id) => void;
  pushChanges: () => Promise<void>;
}

export interface DeckEditorValue extends DraftHistory {
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  getSlideElements: (slideId: Id) => SlideElement[];
  replaceSlideElements: (slideId: Id, elements: SlideElement[], from: SlideElement[]) => void;
  pushChanges: () => Promise<void>;
}

export type StageDraftInput = Pick<StageUpdateInput, 'id' | 'name' | 'background' | 'elements'>;

export interface StageEditorValue extends DraftHistory {
  stages: Stage[];
  currentStageId: Id | null;
  currentStage: Stage | null;
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  nameFocusRequest: number;
  setCurrentStageId: (stageId: Id | null) => void;
  updateStageDraft: (input: StageDraftInput, from?: SlideElement[]) => void;
  replaceStageElements: (elements: SlideElement[], from: SlideElement[]) => void;
  createStage: () => Promise<Id | null>;
  duplicateStage: (stageId: Id) => void;
  deleteCurrentStage: () => Promise<void>;
  deleteStage: (stageId: Id) => Promise<void>;
  /** Persists a drag-reorder of the stage list (writes through — see reorderTheme). */
  reorderStage: (stageId: Id, newOrder: number) => Promise<void>;
  requestNameFocus: (stageId: Id) => void;
  pushChanges: () => Promise<void>;
}

export interface AssetEditorContextValue {
  overlay: OverlayEditorValue;
  theme: ThemeEditorValue;
  deck: DeckEditorValue;
  stage: StageEditorValue;
}
