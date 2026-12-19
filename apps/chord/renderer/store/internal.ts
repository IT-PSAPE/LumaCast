// Types shared by the store core and its slices. `ChordStore` (./types.ts)
// stays the public contract; these are the extras the slices need.
import type { StoreApi } from 'zustand';
import type { ChordDesktopAPI } from '../../shared/desktop-api';
import type { ChordProject } from '../../shared/project';
import type { ExportOperations } from './export-operation';
import type { ChordStore, LoadableDocument, ResolvedMedia } from './types';

export interface UndoEntry {
  project: ChordProject;
  label: string;
}

/**
 * Store fields/methods beyond the `ChordStore` contract: the undo/redo
 * stacks, the transaction bookkeeping `beginTransaction`/`endTransaction`
 * rely on, and the export operation registry.
 */
export interface ChordStoreInternal {
  beginTransaction: (label: string) => void;
  endTransaction: () => void;
  /** Marks a loaded document as holding unsaved work (crash-recovery restore). */
  restoreDocument: (document: LoadableDocument) => void;
  exportOperations: ExportOperations;
  _undoStack: UndoEntry[];
  _redoStack: UndoEntry[];
  _txDepth: number;
  _txBase: ChordProject | null;
  _txLabel: string | null;
  _txMutated: boolean;
}

export type ChordStoreImpl = ChordStore & ChordStoreInternal;

export type StoreGet = StoreApi<ChordStoreImpl>['getState'];
export type StoreSet = StoreApi<ChordStoreImpl>['setState'];

export type UpdateProject = (label: string, mutate: (project: ChordProject) => void, knownMedia?: Partial<ResolvedMedia>) => void;

/** What every slice needs: the desktop API, store access, and the shared core operations. */
export interface SliceContext {
  api: ChordDesktopAPI;
  get: StoreGet;
  set: StoreSet;
  subscribe: StoreApi<ChordStoreImpl>['subscribe'];
  updateProject: UpdateProject;
  /** Resolves media URLs for a project change (see ./core.ts). */
  prepareMedia: (previous: ChordProject | null, next: ChordProject, known?: Partial<ResolvedMedia>) => ResolvedMedia;
  /** The loaded document's lifetime counter. */
  documentSession: { current: number; request: number };
}
