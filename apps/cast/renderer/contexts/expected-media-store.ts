import { create } from 'zustand';
import type { Id } from '@lumacast/kernel';

/** The image or video in the media bin that the pointer rests on, and so may be put on Program next. */
export const useExpectedMediaStore = create<{ pointedAtId: Id | null }>(() => ({ pointedAtId: null }));

export function expectMedia(id: Id): void {
  useExpectedMediaStore.setState({ pointedAtId: id });
}

/** Forgets `id`, unless the pointer has moved on to another by now. */
export function stopExpectingMedia(id: Id): void {
  if (useExpectedMediaStore.getState().pointedAtId === id) useExpectedMediaStore.setState({ pointedAtId: null });
}
