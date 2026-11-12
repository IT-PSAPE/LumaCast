// The two store operations every slice shares: media URL resolution and the
// single `updateProject` funnel. `updateProject` copies the project's top-level
// fields (mutators must only reassign them, never edit nested values), runs the
// mutator, normalises cues, bumps `updatedAt`, shares unchanged subtrees with
// the previous revision (see ./structural-share.ts) and records one undo step
// (unless a transaction is open, in which case the whole run collapses into
// the one step recorded when the transaction ends). Undo bookkeeping lives in
// exactly this place instead of being duplicated across every action.
import { nowIso } from '@lumacast/kernel';
import { normalizeCues } from '../../shared/cue-model';
import type { ChordDesktopAPI } from '../../shared/desktop-api';
import type { ChordProject } from '../../shared/project';
import type { StoreGet, StoreSet, UpdateProject } from './internal';
import { shareStructure } from './structural-share';
import type { ResolvedMedia } from './types';

export const UNDO_LIMIT = 200;

export function mediaPaths(project: ChordProject | null): ResolvedMedia {
  return {
    audioUrl: project?.audio?.path ?? null,
    backgroundUrl: project && project.background.kind !== 'color' ? project.background.media.path : null,
  };
}

export interface StoreCore {
  updateProject: UpdateProject;
  prepareMedia: (previous: ChordProject | null, next: ChordProject, known?: Partial<ResolvedMedia>) => ResolvedMedia;
  /** A loaded instance has its own lifetime even when its project id is reused. */
  documentSession: { current: number; request: number };
}

export function createStoreCore(api: ChordDesktopAPI, get: StoreGet, set: StoreSet): StoreCore {
  const documentSession = { current: 0, request: 0 };
  const missingKey = { audioUrl: 'audio', backgroundUrl: 'background' } as const;
  const mediaRequests: Record<keyof ResolvedMedia, number> = { audioUrl: 0, backgroundUrl: 0 };

  async function resolveMedia(channel: keyof ResolvedMedia, path: string, request: number, session: number): Promise<void> {
    let url: string | null;
    try {
      url = await api.mediaUrl(path);
    } catch {
      // A missing asset must not prevent the other channel or document loading.
      url = null;
    }
    if (session !== documentSession.current || request !== mediaRequests[channel]
      || mediaPaths(get().document.project)[channel] !== path) return;
    set((state) => ({
      media: { ...state.media, [channel]: url },
      mediaMissing: { ...state.mediaMissing, [missingKey[channel]]: url === null },
    }));
  }

  // Clear changed sources in the same update as the project, then resolve each
  // independently. Explicit import URLs supersede pending lookups, while an
  // unrelated edit leaves the current channel and its pending request intact.
  function prepareMedia(previous: ChordProject | null, next: ChordProject, known: Partial<ResolvedMedia> = {}): ResolvedMedia {
    const before = mediaPaths(previous);
    const after = mediaPaths(next);
    const current = get().media;
    let media = current;
    for (const channel of ['audioUrl', 'backgroundUrl'] as const) {
      const supplied = channel in known;
      if (previous !== null && before[channel] === after[channel]
        && (!supplied || known[channel] === current[channel])) continue;
      if (media === current) media = { ...current };
      const request = ++mediaRequests[channel];
      const path = after[channel];
      // A changed reference starts unflagged; a failed lookup re-flags it.
      const unresolved = supplied && path !== null && (known[channel] ?? null) === null;
      if (get().mediaMissing[missingKey[channel]] !== unresolved) {
        set((state) => ({ mediaMissing: { ...state.mediaMissing, [missingKey[channel]]: unresolved } }));
      }
      // A changed reference voids the old reason; a reload re-supplies it.
      if (get().mediaFailures[missingKey[channel]] !== null) {
        set((state) => ({ mediaFailures: { ...state.mediaFailures, [missingKey[channel]]: null } }));
      }
      media[channel] = path === null ? null : supplied ? known[channel] ?? null : null;
      if (path !== null && !supplied) void resolveMedia(channel, path, request, documentSession.current);
    }
    return media;
  }

  const updateProject: UpdateProject = (label, mutate, knownMedia) => {
    const state = get();
    const previous = state.document.project;
    // Shallow copy: mutators only reassign top-level fields (never edit nested
    // values in place), so every untouched subtree keeps its identity and an
    // edit costs O(top-level fields) rather than O(project).
    const draft: ChordProject = { ...previous };
    mutate(draft);
    draft.cues = normalizeCues(draft.cues);
    draft.updatedAt = nowIso();
    const project = shareStructure(previous, draft);
    const media = prepareMedia(previous, project, knownMedia);

    if (state._txDepth > 0) {
      set({
        document: { ...state.document, project },
        media,
        dirty: true,
        _txMutated: true,
        ...(state._txMutated ? {} : { _redoStack: [], canRedo: false }),
      });
      return;
    }

    const undoStack = [...state._undoStack, { project: previous, label }];
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    set({
      document: { ...state.document, project },
      media,
      dirty: true,
      _undoStack: undoStack,
      _redoStack: [],
      canUndo: true,
      canRedo: false,
    });
  };

  return { updateProject, prepareMedia, documentSession };
}
