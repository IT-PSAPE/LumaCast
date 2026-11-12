// Cue editing actions. Every mutation funnels through `updateProject`.
import { createId } from '@lumacast/kernel';
import {
  deleteCues as deleteCuesPure,
  frameDurationMs,
  insertCue,
  moveCues as moveCuesPure,
  normalizeOverride,
  splitCue as splitCuePure,
  trimCue as trimCuePure,
} from '../../../shared/cue-model';
import type { ChordCue } from '../../../shared/project';
import type { ChordStoreImpl, SliceContext } from '../internal';

type CueSlice = Pick<ChordStoreImpl,
  | 'addCue' | 'updateCue' | 'setCueText' | 'moveCues' | 'trimCue' | 'splitCueAt' | 'deleteCues' | 'duplicateCue'
  | 'detachCue' | 'relinkCue' | 'setCueOverride' | 'replaceCues'>;

export function createCueSlice({ get, set }: SliceContext): CueSlice {
  return {
    addCue: (startMs, text = 'New line') => {
      const id = createId();
      const cue: ChordCue = { id, startMs, endMs: null, text, override: null };
      get().updateProject('Add cue', (draft) => {
        draft.cues = insertCue(draft.cues, cue);
      });
      get().select([id]);
      return id;
    },

    updateCue: (id, patch) => {
      get().updateProject('Edit cue', (draft) => {
        draft.cues = draft.cues.map((cue) => (cue.id === id ? { ...cue, ...patch } : cue));
      });
    },

    setCueText: (id, text, richBody) => {
      get().updateProject('Edit text', (draft) => {
        draft.cues = draft.cues.map((cue) => (cue.id === id ? { ...cue, text, richBody } : cue));
      });
    },

    moveCues: (ids, deltaMs) => {
      get().updateProject(ids.length > 1 ? 'Move cues' : 'Move cue', (draft) => {
        draft.cues = moveCuesPure(draft.cues, ids, deltaMs);
      });
    },

    trimCue: (id, edge, timeMs) => {
      get().updateProject('Trim cue', (draft) => {
        draft.cues = trimCuePure(draft.cues, id, edge, timeMs, draft.composition.fps);
      });
    },

    splitCueAt: (id, timeMs) => {
      let newId: string | null = null;
      get().updateProject('Split cue', (draft) => {
        const result = splitCuePure(draft.cues, id, timeMs, createId);
        draft.cues = result.cues;
        if (result.newId !== id) newId = result.newId;
      });
      if (newId) set({ selection: [newId], selectionAnchorId: newId });
    },

    deleteCues: (ids) => {
      get().updateProject(ids.length > 1 ? `Delete ${ids.length} cues` : 'Delete cue', (draft) => {
        draft.cues = deleteCuesPure(draft.cues, ids);
      });
      set((state) => {
        const selection = state.selection.filter((id) => !ids.includes(id));
        return {
          selection,
          selectionAnchorId: state.selectionAnchorId && selection.includes(state.selectionAnchorId)
            ? state.selectionAnchorId
            : selection.at(-1) ?? null,
        };
      });
    },

    duplicateCue: (id, startMs) => {
      const source = get().document.project.cues.find((cue) => cue.id === id);
      if (!source) return null;
      const frame = frameDurationMs(get().document.project.composition.fps);
      const starts = new Set(get().document.project.cues.map((cue) => cue.startMs));
      let start = Math.max(0, startMs);
      while (starts.has(start)) start += frame;
      const copyId = createId();
      const duration = source.endMs === null ? null : source.endMs - source.startMs;
      const copy: ChordCue = { ...source, id: copyId, startMs: start, endMs: duration === null ? null : start + duration };
      get().updateProject('Duplicate cue', (draft) => {
        draft.cues = insertCue(draft.cues, copy);
      });
      get().select([copyId]);
      return copyId;
    },

    detachCue: (id) => {
      // A detached-but-unedited cue's override is `{}` (present, but every
      // field still inherits) — deliberately not run through
      // `normalizeOverride`, which would collapse an empty object back to
      // `null` and undo the detach it was meant to record.
      get().updateProject('Detach cue', (draft) => {
        draft.cues = draft.cues.map((cue) => (cue.id === id ? { ...cue, override: cue.override ?? {} } : cue));
      });
    },

    relinkCue: (id) => {
      get().updateProject('Relink cue', (draft) => {
        draft.cues = draft.cues.map((cue) => (cue.id === id ? { ...cue, override: null } : cue));
      });
    },

    setCueOverride: (id, override) => {
      get().updateProject('Edit style', (draft) => {
        draft.cues = draft.cues.map((cue) => (
          // A detached cue whose every field was reset stays detached (`{}`):
          // only `relinkCue` may hand it back to the theme.
          cue.id === id ? { ...cue, override: override ? (normalizeOverride(override) ?? {}) : null } : cue
        ));
      });
    },

    replaceCues: (cues) => {
      get().updateProject('Import cues', (draft) => {
        draft.cues = cues;
      });
      set({ selection: [], selectionAnchorId: null });
    },
  };
}
