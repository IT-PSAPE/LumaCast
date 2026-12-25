import type { AutoJob, ExportJob, Histogram, Photo, Point, Recipe, Shoot, UndoState } from '@lumacast/photo-model';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Shape } from '../stage/crop-frame';
import type { Closeup } from '../stage/view';
import type { Prefs } from './prefs';

export type Filter = 'all' | 'picks' | 'unflagged' | 'rejects';
export type Sort = 'time' | 'name' | 'rating';
export type Tool = 'adjust' | 'crop' | 'retouch' | 'masks';
/** `export-selected` is the same dialog, asked for from the photos themselves. */
export type Dialog = 'export' | 'export-selected' | 'assistant' | 'removed';

/** What the next stroke looks like, for the retouch and mask brushes. */
export const brushSize = { smallest: 0.002, largest: 0.3 };
export interface Brush { mode: 'heal' | 'clone'; erase: boolean; radius: number; feather: number; strength: number }

export interface State {
  /** The catalog has been read once. */
  ready: boolean;
  version: number;
  photos: ReadonlyMap<string, Photo>;
  order: readonly string[];
  shoots: readonly Shoot[];
  jobs: readonly ExportJob[];
  auto: AutoJob | null;
  history: UndoState;
  importing: { done: number; total: number } | null;

  shoot: string | null;
  filter: Filter;
  sort: Sort;
  /** The photo on the stage. */
  active: string | null;
  /** What edits and flags apply to. Always holds the active photo. */
  selected: readonly string[];
  /** Changes on screen that the library has not confirmed yet, by photo. */
  drafts: Readonly<Record<string, Partial<Recipe>>>;
  /** Of the photo named, so it never speaks for another one. */
  histogram: { id: string; counts: Histogram } | null;
  copied: Recipe | null;
  /** A suggestion the engine is working out. */
  asking: 'light' | 'color' | 'straighten' | 'people' | null;

  grid: boolean;
  tool: Tool;
  zoom: 'fit' | Closeup;
  compare: boolean;
  clipping: boolean;
  /** The colour picker for white balance waits for a click on the photo. */
  picking: boolean;
  mask: string | null;
  /** The part of a mask that the panel and the stage work on. Another mask starts at its first part. */
  part: { mask: string; index: number } | null;
  showMask: boolean;
  spot: string | null;
  brush: Brush;
  /** The stroke under the pointer, before it is part of the edit. */
  stroke: { points: readonly Point[]; radius: number } | null;
  /** The shape chosen for the crop; null reads it from the crop. */
  shape: Shape | null;
  dialog: Dialog | null;
  autoOpen: boolean;
  prefs: Prefs;
}

export function firstState(prefs: Prefs): State {
  return {
    ready: false, version: 0, photos: new Map(), order: [], shoots: [], jobs: [], auto: null, history: { undo: null, redo: null, step: null }, importing: null,
    shoot: null, filter: 'all', sort: 'time', active: null, selected: [], drafts: {}, histogram: null, copied: null, asking: null,
    grid: false, tool: 'adjust', zoom: 'fit', compare: false, clipping: false, picking: false, mask: null, part: null, showMask: false, spot: null,
    brush: { mode: 'heal', erase: false, radius: 0.02, feather: 50, strength: 100 }, stroke: null, shape: null,
    dialog: null, autoOpen: false, prefs,
  };
}

export interface Store {
  get: () => State;
  set: (change: Partial<State> | ((state: State) => Partial<State>)) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore(first: State): Store {
  let state = first;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(change) {
      const update = typeof change === 'function' ? change(state) : change;
      state = { ...state, ...update };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const StoreContext = createContext<Store | null>(null);
export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('The store is missing');
  return store;
}
/** `select` must return the same value for the same state; build lists with the remembered readers in `view.ts`. */
export function useFlux<T>(select: (state: State) => T): T {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
