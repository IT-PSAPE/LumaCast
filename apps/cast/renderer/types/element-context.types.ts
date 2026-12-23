import type { Id } from '@lumacast/kernel';
import type { AlignEdge, AlignTarget, DistributeAxis, MediaAsset, RichBody, SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import type { ElementInspectorDraft } from './ui';

export interface MediaImportOptions {
  /** Reject when no files were imported, so a picker can remain open for retry. */
  rejectOnNoImports?: boolean;
}

export interface ElementContextValue {
  selectedElementId: Id | null;
  selectedElementIds: Id[];
  primarySelectedElementId: Id | null;
  selectedElement: SlideElement | null;
  effectiveElements: SlideElement[];
  baseElements: SlideElement[];
  draftElements: Record<Id, Partial<SlideElement>>;
  elementDraft: ElementInspectorDraft | null;
  elementPayloadDraft: SlideElement['payload'] | null;
  lockAspectRatio: boolean;
  isCanvasInteracting: boolean;
  selectElement: (id: Id | null) => void;
  selectElements: (ids: Id[]) => void;
  toggleElementSelection: (id: Id) => void;
  clearSelection: () => void;
  setDraftElements: React.Dispatch<React.SetStateAction<Record<Id, Partial<SlideElement>>>>;
  setElementDraft: React.Dispatch<React.SetStateAction<ElementInspectorDraft | null>>;
  setElementPayloadDraft: React.Dispatch<React.SetStateAction<SlideElement['payload'] | null>>;
  setLockAspectRatio: React.Dispatch<React.SetStateAction<boolean>>;
  setCanvasInteracting: React.Dispatch<React.SetStateAction<boolean>>;
  commitElementUpdates: (updates: ElementUpdateInput[], withHistory?: boolean) => Promise<void>;
  deleteSelected: () => Promise<number>;
  toggleElementVisibility: (id: Id, visible: boolean) => Promise<void>;
  toggleElementLock: (id: Id, locked: boolean) => Promise<void>;
  renameElement: (id: Id, name: string) => Promise<void>;
  reorderElements: (idsBackToFront: Id[]) => Promise<void>;
  setElementRichText: (id: Id, body: RichBody) => Promise<void>;
  groupSelection: (elementIds?: Id[], name?: string) => Promise<Id | null>;
  ungroupSelection: (groupId?: Id) => Promise<Id[]>;
  alignSelection: (edge: AlignEdge, target: AlignTarget, elementIds?: Id[]) => Promise<void>;
  distributeSelection: (axis: DistributeAxis, elementIds?: Id[]) => Promise<void>;
  nudgeSelection: (dx: number, dy: number, historyBatchId?: string) => Promise<void>;
  copySelection: (elementIds?: readonly Id[]) => boolean;
  cutSelection: () => Promise<void>;
  pasteSelection: () => Promise<void>;
  duplicateSelection: (elementIds?: readonly Id[], offset?: { x: number; y: number }) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string;
  redoLabel: string;
  createText: () => Promise<void>;
  createShape: () => Promise<void>;
  createFromMedia: (asset: MediaAsset, x: number, y: number) => Promise<void>;
  createOverlay: () => Promise<void>;
  toggleOverlay: (overlayId: Id, enabled: boolean) => Promise<void>;
  importMedia: (files: FileList | readonly File[], kind?: MediaAsset['type'], options?: MediaImportOptions) => Promise<Id[] | undefined>;
  deleteMedia: (id: Id) => Promise<void>;
  changeMediaSrc: (id: Id, file: File) => Promise<void>;
}
