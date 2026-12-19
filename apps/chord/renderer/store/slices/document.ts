// Document lifecycle, history and transactions.
import { createId, nowIso } from '@lumacast/kernel';
import { createEmptyProject } from '../../../shared/project-schema';
import { UNDO_LIMIT } from '../core';
import { emptyExportJob } from './export';
import type { ChordStoreImpl, SliceContext } from '../internal';
import type { LoadableDocument, MediaFailures } from '../types';

type DocumentSlice = Pick<ChordStoreImpl,
  | 'document' | 'dirty' | 'canUndo' | 'canRedo' | '_undoStack' | '_redoStack' | '_txDepth' | '_txBase' | '_txLabel' | '_txMutated'
  | 'getDocumentSession' | 'loadDocument' | 'restoreDocument' | 'newDocument' | 'openDocument' | 'saveDocument'
  | 'updateProject' | 'undo' | 'redo' | 'beginTransaction' | 'endTransaction'>;

export function createDocumentSlice(ctx: SliceContext): DocumentSlice {
  const { api, get, set, updateProject, prepareMedia, documentSession } = ctx;
  let pendingSave = Promise.resolve();

  function failuresFor(document: LoadableDocument): MediaFailures {
    const failures: MediaFailures = { audio: null, background: null };
    for (const failure of document.mediaFailures ?? []) {
      failures[failure.channel] = { path: failure.path, reason: failure.reason };
    }
    return failures;
  }

  function resetFor(document: LoadableDocument, dirty: boolean): Partial<ChordStoreImpl> {
    return {
      // The failure list is load-time metadata, not part of the document.
      document: 'mediaFailures' in document ? { project: document.project, path: document.path } : document,
      dirty,
      selection: [],
      selectionAnchorId: null,
      tool: 'select',
      tapIndex: null,
      tapOrder: null,
      inspectorTab: 'cue',
      playback: { playing: false, timeMs: 0, loop: false },
      media: prepareMedia(null, document.project),
      mediaFailures: failuresFor(document),
      exportJob: emptyExportJob(),
      _undoStack: [],
      _redoStack: [],
      _txDepth: 0,
      _txBase: null,
      _txLabel: null,
      _txMutated: false,
      canUndo: false,
      canRedo: false,
    };
  }

  function load(document: LoadableDocument, dirty: boolean): void {
    documentSession.current += 1;
    documentSession.request += 1;
    set(resetFor(document, dirty));
    void api.setDocumentState({ title: document.project.title, path: document.path, dirty });
  }

  return {
    // A fresh, untitled, empty project so the editor opens straight into it
    // and the rest of the shell has a real document to read before `newDocument`/
    // `openDocument` ever runs (matches how the app opens in practice: an
    // untitled document exists from launch, mirroring most desktop apps).
    document: { project: createEmptyProject(nowIso(), createId()), path: null },
    dirty: false,
    canUndo: false,
    canRedo: false,
    _undoStack: [],
    _redoStack: [],
    _txDepth: 0,
    _txBase: null,
    _txLabel: null,
    _txMutated: false,

    getDocumentSession: () => documentSession.current,
    loadDocument: (document) => load(document, false),
    // A crash-recovered document is the user's unsaved work: it loads dirty
    // so Save, the close guard and autosave all keep treating it that way.
    restoreDocument: (document) => load(document, true),

    newDocument: async () => {
      const request = ++documentSession.request;
      const document = await api.newProject();
      if (request === documentSession.request) get().loadDocument(document);
    },

    openDocument: async (path) => {
      const request = ++documentSession.request;
      const document = await api.openProject(path);
      if (document && request === documentSession.request) get().loadDocument(document);
    },

    saveDocument: (saveAs) => {
      const session = documentSession.current;
      const project = get().document.project;
      // Preserve the invocation's revision, but let a preceding Save As supply
      // the destination. Serial writes prevent an older save finishing last.
      const saving = pendingSave.then(async () => {
        if (session !== documentSession.current) return;
        const path = await api.saveProject({ project, path: get().document.path }, { saveAs });
        if (path === null || session !== documentSession.current) return;
        const current = get();
        const dirty = current.document.project !== project;
        set({ document: { ...current.document, path }, dirty });
        void api.setDocumentState({ title: current.document.project.title, path, dirty });
      });
      pendingSave = saving.catch(() => {});
      return saving;
    },

    updateProject,

    undo: () => {
      const state = get();
      const entry = state._undoStack.at(-1);
      if (!entry) return;
      const undoStack = state._undoStack.slice(0, -1);
      const redoStack = [...state._redoStack, { project: state.document.project, label: entry.label }];
      if (redoStack.length > UNDO_LIMIT) redoStack.shift();
      set({
        document: { ...state.document, project: entry.project },
        media: prepareMedia(state.document.project, entry.project),
        dirty: true,
        _undoStack: undoStack,
        _redoStack: redoStack,
        canUndo: undoStack.length > 0,
        canRedo: true,
      });
    },

    redo: () => {
      const state = get();
      const entry = state._redoStack.at(-1);
      if (!entry) return;
      const redoStack = state._redoStack.slice(0, -1);
      const undoStack = [...state._undoStack, { project: state.document.project, label: entry.label }];
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
      set({
        document: { ...state.document, project: entry.project },
        media: prepareMedia(state.document.project, entry.project),
        dirty: true,
        _undoStack: undoStack,
        _redoStack: redoStack,
        canUndo: true,
        canRedo: redoStack.length > 0,
      });
    },

    beginTransaction: (label) => {
      const state = get();
      if (state._txDepth > 0) {
        set({ _txDepth: state._txDepth + 1 });
        return;
      }
      set({ _txDepth: 1, _txBase: state.document.project, _txLabel: label, _txMutated: false });
    },

    endTransaction: () => {
      const state = get();
      if (state._txDepth === 0) return;
      if (state._txDepth > 1) {
        set({ _txDepth: state._txDepth - 1 });
        return;
      }
      const { _txBase, _txLabel, _txMutated } = state;
      set({ _txDepth: 0, _txBase: null, _txLabel: null, _txMutated: false });
      if (_txMutated && _txBase) {
        const undoStack = [...get()._undoStack, { project: _txBase, label: _txLabel ?? 'Edit' }];
        if (undoStack.length > UNDO_LIMIT) undoStack.shift();
        set({ _undoStack: undoStack, canUndo: true });
      }
    },
  };
}
