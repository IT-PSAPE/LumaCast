// Transport state and tap-to-mark.
import { createId } from '@lumacast/kernel';
import { frameDurationMs, insertCue, quantizeToFrame } from '../../../shared/cue-model';
import { timelineEndMs } from '../../utils/timeline-end';
import type { ChordStoreImpl, SliceContext } from '../internal';

type PlaybackSlice = Pick<ChordStoreImpl,
  | 'playback' | 'play' | 'pause' | 'togglePlay' | 'seek' | 'stepFrames' | 'setLoop' | 'tick' | 'tapMark'>;

export function createPlaybackSlice({ get, set }: SliceContext): PlaybackSlice {
  return {
    playback: { playing: false, timeMs: 0, loop: false },

    // ── Playback ─────────────────────────────────────────────────────
    play: () => set((state) => ({ playback: { ...state.playback, playing: true } })),
    pause: () => set((state) => ({ playback: { ...state.playback, playing: false } })),
    togglePlay: () => set((state) => ({ playback: { ...state.playback, playing: !state.playback.playing } })),

    seek: (timeMs) => {
      const state = get();
      const end = Math.max(0, timelineEndMs(state.document.project));
      const clamped = Math.min(Math.max(0, timeMs), end);
      set({ playback: { ...state.playback, timeMs: clamped } });
    },

    stepFrames: (frames) => {
      const state = get();
      const step = frameDurationMs(state.document.project.composition.fps);
      get().seek(state.playback.timeMs + frames * step);
    },

    setLoop: (loop) => set((state) => ({ playback: { ...state.playback, loop } })),

    tick: (timeMs) => set((state) => ({ playback: { ...state.playback, timeMs } })),

    tapMark: () => {
      const state = get();
      const project = state.document.project;
      const index = state.tapIndex ?? 0;
      // `tapOrder` is the stable order captured when tap mode started;
      // `project.cues` itself gets re-sorted by `startMs` on every
      // `updateProject`, so once a tap re-times a cue ahead of its
      // neighbours, a live array position no longer points at "the next
      // untimed cue" (see the field doc in `./types.ts`).
      const order = state.tapOrder ?? project.cues.map((cue) => cue.id);
      const quantized = quantizeToFrame(state.playback.timeMs, project.composition.fps);

      if (index < order.length) {
        const targetId = order[index]!;
        get().updateProject('Time cue', (draft) => {
          draft.cues = draft.cues.map((cue) => (cue.id === targetId ? { ...cue, startMs: quantized } : cue));
        });
        set({ tapIndex: index + 1, tapOrder: order, selection: [targetId], selectionAnchorId: targetId });
      } else {
        const id = createId();
        get().updateProject('Add cue', (draft) => {
          draft.cues = insertCue(draft.cues, { id, startMs: quantized, endMs: null, text: 'New line', override: null });
        });
        set({ tapIndex: index + 1, tapOrder: [...order, id], selection: [id], selectionAnchorId: id });
      }
    },
  };
}
