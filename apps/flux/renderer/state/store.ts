import type { SettingsPart } from '@lumacast/agent-chat';
import type { AutoJob, ExportJob, Flag, Histogram, ImportJob, Photo, Point, Recipe, Shoot, UndoState } from '@lumacast/photo-model';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Closeup } from '../stage/view';
import type { CardNote, CardSource } from './card';
import type { Prefs } from './prefs';

/** Library is for choosing photos, Edit for working on the chosen ones. */
export type View = 'library' | 'edit';
export type Mark = 'picks' | 'unflagged' | 'rejects';
export type Filter = 'all' | Mark | 'starred';
export interface StarRule { how: 'least' | 'exactly' | 'most'; stars: number }
/** What the rail in Edit shows. */
export interface Rail {
  /** The photos that were selected in Library, or none. */
  chosen: readonly string[];
  /** Show those; otherwise the marks decide. */
  selected: boolean;
  marks: readonly Mark[];
  stars: StarRule | null;
  /** The photo that was opened stays in the rail while it keeps this flag, also when the rest does not let it through. */
  opened: { id: string; flag: Flag | null } | null;
  /** A person set another filter than the one it came with. It is still there after a visit to Library. */
  own: boolean;
}
export type Sort = 'time' | 'name' | 'rating';
export type Tool = 'adjust' | 'crop' | 'retouch' | 'masks';
/** `export-selected` is the same dialog, asked for from the photos themselves. */
export type SettingsPage = 'general' | 'import' | 'shortcuts' | SettingsPart;
export type Dialog = 'export' | 'export-selected' | 'removed' | 'settings' | 'card';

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
  /** The library's imports: at work, or stopped before their end. */
  imports: readonly ImportJob[];
  /** This window has asked for one and waits for its answer. */
  importing: boolean;
  /** The memory card its dialog asks about. */
  card: CardSource | null;
  /** How the last copy from a card went, until it is put away or another card is read. */
  cardNote: CardNote | null;
  /** Exports that left photos out and that the person does not want to hear of any more. */
  exportsPutAway: readonly string[];

  view: View;
  shoot: string | null;
  /** What Library shows. */
  filter: Filter;
  /** Starred shows photos with this many stars and up. */
  least: number;
  rail: Rail;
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

  /** In Library: every photo, or one of them large. */
  grid: boolean;
  /** How far the grid was scrolled when it was last on screen, and what it showed. */
  gridAt: { shape: string; top: number } | null;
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
  /** The ratio chosen for the crop, as it lies on the photo; null reads it from the crop. */
  ratio: string | null;
  /** Dragging the crop keeps its ratio. */
  ratioLock: boolean;
  dialog: Dialog | null;
  settingsPage: SettingsPage;
  autoOpen: boolean;
  prefs: Prefs;
}

export const emptyRail: Rail = { chosen: [], selected: false, marks: ['picks', 'unflagged'], stars: null, opened: null, own: false };

export function firstState(prefs: Prefs): State {
  return {
    ready: false, version: 0, photos: new Map(), order: [], shoots: [], jobs: [], auto: null, history: { undo: null, redo: null, step: null }, imports: [], importing: false, card: null, cardNote: null, exportsPutAway: [],
    view: 'library', shoot: null, filter: 'all', least: 1, rail: emptyRail, sort: 'time', active: null, selected: [], drafts: {}, histogram: null, copied: null, asking: null,
    grid: true, gridAt: null, tool: 'adjust', zoom: 'fit', compare: false, clipping: false, picking: false, mask: null, part: null, showMask: false, spot: null,
    brush: { mode: 'heal', erase: false, radius: 0.02, feather: 50, strength: 100 }, stroke: null, ratio: null, ratioLock: true,
    dialog: null, settingsPage: 'general', autoOpen: false, prefs,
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
