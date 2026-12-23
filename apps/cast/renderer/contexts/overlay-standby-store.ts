import { create } from 'zustand';
import type { Id } from '@lumacast/kernel';

interface OverlayStandbyState {
  /** Overlays that were shown or pointed at, newest first. */
  expectedIds: readonly Id[];
  /** The pictures this window keeps ready, one for the media layer among them. An NDI output's window keeps its own copies. */
  images: readonly string[];
}

export const useOverlayStandbyStore = create<OverlayStandbyState>(() => ({ expectedIds: [], images: [] }));

/** Puts these overlays first among those whose pictures are kept ready. */
export function expectOverlays(ids: readonly Id[]): void {
  useOverlayStandbyStore.setState(({ expectedIds }) => {
    const next = [...new Set([...ids, ...expectedIds])];
    return next.every((id, index) => id === expectedIds[index]) ? {} : { expectedIds: next };
  });
}
