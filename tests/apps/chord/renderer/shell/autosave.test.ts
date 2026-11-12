import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutosave } from '../../../../../apps/chord/renderer/shell/autosave';
import { createChordStore } from '../../../../../apps/chord/renderer/store/create-store';
import { createMockApi } from '../../../../../apps/chord/renderer/mock-api';
import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import type { ChordDesktopAPI, RecoveryEntry } from '../../../../../apps/chord/shared/desktop-api';
import type { ProjectDocument } from '../../../../../apps/chord/shared/project';

const INTERVAL = 2000;

function doc(id: string, path: string | null = null): ProjectDocument {
  return { project: createEmptyProject('2026-01-01T00:00:00.000Z', id), path };
}

/** An in-memory recovery area behind the same API surface the preload exposes. */
function recoveryApi() {
  const files = new Map<string, ProjectDocument>();
  const api = {
    ...createMockApi(),
    writeRecovery: vi.fn(async (document: ProjectDocument) => { files.set(document.project.id, document); }),
    clearRecovery: vi.fn(async (id: string) => { files.delete(id); }),
    listRecovery: vi.fn(async (): Promise<RecoveryEntry[]> => [...files.values()].map((d) => ({ id: d.project.id, title: d.project.title, path: d.path, savedAt: 'x' }))),
  };
  return { api: api as ChordDesktopAPI & typeof api, files };
}

function setup(first = doc('doc-a')) {
  const { api, files } = recoveryApi();
  const store = createChordStore(api);
  store.getState().loadDocument(first);
  const autosave = createAutosave({ api, store, intervalMs: INTERVAL });
  return { api, files, store, autosave };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('crash-recovery autosave', () => {
  it('writes nothing for a clean document', async () => {
    const { api } = setup();
    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    expect(api.writeRecovery).not.toHaveBeenCalled();
  });

  it('snapshots a dirty document after the interval, with its latest edits', async () => {
    const { api, files, store } = setup();
    store.getState().setTitle('First');
    store.getState().setTitle('Second');
    expect(api.writeRecovery).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(api.writeRecovery).toHaveBeenCalledTimes(1);
    expect(files.get('doc-a')?.project.title).toBe('Second');
  });

  it('keeps writing during a long uninterrupted edit (throttle, not debounce)', async () => {
    const { api, store } = setup();
    for (let i = 0; i < 6; i++) {
      store.getState().setTitle(`Typing ${i}`);
      await vi.advanceTimersByTimeAsync(INTERVAL / 2 + 100);
    }
    expect(api.writeRecovery.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('clears the snapshot once the document is saved', async () => {
    const { api, files, store } = setup();
    api.saveProject = vi.fn(async () => '/songs/a.lumachord');
    store.getState().setTitle('Edited');
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(files.has('doc-a')).toBe(true);

    await store.getState().saveDocument();
    await vi.advanceTimersByTimeAsync(0);

    expect(api.clearRecovery).toHaveBeenCalledWith('doc-a');
    expect(files.has('doc-a')).toBe(false);
  });

  it('does not write a snapshot for a document saved before the interval elapsed', async () => {
    const { api, store } = setup();
    api.saveProject = vi.fn(async () => '/songs/a.lumachord');
    store.getState().setTitle('Edited');
    await store.getState().saveDocument();
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(api.writeRecovery).not.toHaveBeenCalled();
    expect(api.clearRecovery).not.toHaveBeenCalled();
  });

  it('clears the old document\'s snapshot when another document replaces it (discard / save elsewhere)', async () => {
    const { files, store } = setup();
    store.getState().setTitle('Discarded work');
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(files.has('doc-a')).toBe(true);

    store.getState().loadDocument(doc('doc-b'));
    await vi.advanceTimersByTimeAsync(0);

    expect(files.has('doc-a')).toBe(false);
  });

  it('keeps several documents\' snapshots separate: clearing one leaves the others', async () => {
    const { api, files, store } = setup();
    store.getState().setTitle('A edited');
    await vi.advanceTimersByTimeAsync(INTERVAL);
    // Another window's document, written by its own renderer into the same area.
    files.set('doc-other-window', doc('doc-other-window'));

    store.getState().loadDocument(doc('doc-b'));
    await vi.advanceTimersByTimeAsync(0);
    store.getState().setTitle('B edited');
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect([...files.keys()].sort()).toEqual(['doc-b', 'doc-other-window']);
    expect(api.clearRecovery).not.toHaveBeenCalledWith('doc-other-window');
  });

  it('discard() removes the current snapshot and cancels a pending write (closing without saving)', async () => {
    const { api, files, store, autosave } = setup();
    store.getState().setTitle('Edited');
    await vi.advanceTimersByTimeAsync(INTERVAL);
    store.getState().setTitle('Edited more');

    await autosave.discard();
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);

    expect(files.has('doc-a')).toBe(false);
    expect(api.writeRecovery).toHaveBeenCalledTimes(1);
  });

  it('rearm() restores the snapshot when a close was vetoed after discard()', async () => {
    const { files, store, autosave } = setup();
    store.getState().setTitle('Edited');
    await autosave.discard();
    expect(files.has('doc-a')).toBe(false);

    autosave.rearm();
    await vi.advanceTimersByTimeAsync(0);

    expect(files.get('doc-a')?.project.title).toBe('Edited');
  });

  it('snapshots a restored (dirty-on-load) document and reports write failures without stopping', async () => {
    const { api, store, autosave } = setup();
    autosave.dispose();
    const onError = vi.fn();
    api.writeRecovery.mockRejectedValueOnce(new Error('disk full'));
    const failing = createAutosave({ api, store, intervalMs: INTERVAL, onError });
    store.getState().restoreDocument(doc('doc-r', '/songs/r.lumachord'));
    expect(store.getState().dirty).toBe(true);

    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(onError).toHaveBeenCalled();
    store.getState().setTitle('Next edit');
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(api.writeRecovery).toHaveBeenCalled();
    failing.dispose();
  });

  it('stops after dispose', async () => {
    const { api, store, autosave } = setup();
    store.getState().setTitle('Edited');
    autosave.dispose();
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(api.writeRecovery).not.toHaveBeenCalled();
  });
});
