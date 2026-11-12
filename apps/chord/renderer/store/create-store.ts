// The Zustand implementation of the `ChordStore` contract (see `./types.ts`,
// which this file must satisfy exactly). The store is composed from slices —
// document/history, cues, look, view, playback, export (./slices) — over a
// shared core (./core.ts) that owns the single `updateProject` funnel and
// media URL resolution. Every project mutation goes through that funnel, so
// undo bookkeeping exists in one place.
import { create } from 'zustand';
import type { ChordDesktopAPI } from '../../shared/desktop-api';
import { createStoreCore } from './core';
import type { ChordStoreImpl, SliceContext } from './internal';
import { createCueSlice } from './slices/cues';
import { createDocumentSlice } from './slices/document';
import { createExportSlice } from './slices/export';
import { createLookSlice } from './slices/look';
import { createPlaybackSlice } from './slices/playback';
import { createViewSlice } from './slices/view';

export type { ChordStoreImpl } from './internal';

export function createChordStore(api: ChordDesktopAPI) {
  return create<ChordStoreImpl>()((set, get, store) => {
    const core = createStoreCore(api, get, set);
    const context: SliceContext = { api, get, set, subscribe: store.subscribe, ...core };
    return {
      ...createDocumentSlice(context),
      ...createCueSlice(context),
      ...createLookSlice(context),
      ...createViewSlice(context),
      ...createPlaybackSlice(context),
      ...createExportSlice(context),
      media: { audioUrl: null, backgroundUrl: null },
      mediaMissing: { audio: false, background: false },
      mediaFailures: { audio: null, background: null },
    };
  });
}
