import { createContext, useContext, useSyncExternalStore } from "react";
import type { Recipe } from "@lumacast/photo-model";
import type { PhotoDraft } from "../photo-draft";
import type { HistogramData, PixelReadout } from "../histogram-data";

export type View = "gallery" | "editor";
export type NoticeTone = "info" | "success" | "warning" | "error";
export type ClipKind = "shadows" | "highlights";

/** Renderer session state that is not catalog data. */
export interface UiState {
  view: View;
  section: string;
  query: string;
  sort: string;
  minRating: number;
  thumbSize: number;
  /** Selected photo ids; the catalog persists them lazily, this is authoritative while the UI runs. */
  selection: string[];
  activeId: string | undefined;
  draft: PhotoDraft | null;
  clipboard: Partial<Recipe> | undefined;
  tab: string;
  aspect: string;
  locked: boolean;
  clipping: { shadows: boolean; highlights: boolean };
  clipHover: ClipKind | null;
  histogramFrame: { id: string; data: HistogramData | null } | null;
  pixelSample: PixelReadout;
  leftWidth: number;
  rightWidth: number;
  notice: string;
  /** How the notice is shown (toast tone); reset to info once shown. */
  noticeTone: NoticeTone;
  /** In-flight commands; the UI is "busy" while this is above zero. */
  pendingWork: number;
  /** Files inspected so far by a running import (null when none). */
  importProgress: { done: number; total: number } | null;
  exportIds: string[] | null;
  agentOpen: boolean;
  removedOpen: boolean;
  /** A photo the gallery should scroll to and focus once (consumed by the grid). */
  focusPhotoId: string | null;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function readWidth(key: string, fallback: number, min: number): number {
  try {
    return clamp(Number(localStorage.getItem(key)) || fallback, min, 480);
  } catch {
    return fallback;
  }
}

export function createUiStore(overrides: Partial<UiState> = {}) {
  let state: UiState = {
    view: "gallery",
    section: "all",
    query: "",
    sort: "name",
    minRating: 0,
    thumbSize: 190,
    selection: [],
    activeId: undefined,
    draft: null,
    clipboard: undefined,
    tab: "Adjustments",
    aspect: "free",
    locked: false,
    clipping: { shadows: false, highlights: false },
    clipHover: null,
    histogramFrame: null,
    pixelSample: null,
    leftWidth: readWidth("leftPanelWidth", 220, 180),
    rightWidth: readWidth("rightPanelWidth", 280, 240),
    notice: "",
    noticeTone: "info",
    pendingWork: 0,
    importProgress: null,
    exportIds: null,
    agentOpen: false,
    removedOpen: false,
    focusPhotoId: null,
    ...overrides,
  };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch: Partial<UiState> | ((current: UiState) => Partial<UiState>)) {
      const next = typeof patch === "function" ? patch(state) : patch;
      const changed = (Object.keys(next) as (keyof UiState)[]).some((key) => !Object.is(next[key], state[key]));
      if (!changed) return;
      const before = state;
      state = { ...state, ...next };
      if (state.leftWidth !== before.leftWidth || state.rightWidth !== before.rightWidth) {
        try {
          localStorage.setItem("leftPanelWidth", String(state.leftWidth));
          localStorage.setItem("rightPanelWidth", String(state.rightWidth));
        } catch {
          /* Panel widths are a convenience. */
        }
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type UiStore = ReturnType<typeof createUiStore>;

export const UiStoreContext = createContext<UiStore | null>(null);

export function useUiStore(): UiStore {
  const store = useContext(UiStoreContext);
  if (!store) throw new Error("UiStoreContext is missing");
  return store;
}

/** Subscribes to one slice. The selector must return a primitive or a stable reference. */
export function useUi<T>(selector: (state: UiState) => T): T {
  const store = useUiStore();
  return useSyncExternalStore(store.subscribe, () => selector(store.get()), () => selector(store.get()));
}
