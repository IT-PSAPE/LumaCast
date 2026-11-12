import { describe, expect, it, vi } from 'vitest';
import { createChordStore } from '../../../../../apps/chord/renderer/store/create-store';
import { createMockApi } from '../../../../../apps/chord/renderer/mock-api';
import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import type { ChordDesktopAPI, MediaFailure } from '../../../../../apps/chord/shared/desktop-api';

const withAudio = (path = '/gone.mp3') => ({
  ...createEmptyProject('2026-01-01T00:00:00.000Z', 'p'),
  audio: { path, name: 'gone.mp3', durationMs: 1000 },
});
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function setup(api: Partial<ChordDesktopAPI> = {}) {
  return createChordStore({ ...createMockApi(), mediaUrl: vi.fn(async () => null), ...api });
}

describe('media failure reasons on load', () => {
  it('keeps the reason main reported next to the missing flag', async () => {
    const store = setup();
    const mediaFailures: MediaFailure[] = [{ channel: 'audio', path: '/gone.mp3', reason: 'not-found' }];
    store.getState().loadDocument({ project: withAudio(), path: '/p.lumachord', mediaFailures });
    await flush();

    expect(store.getState().mediaMissing.audio).toBe(true);
    expect(store.getState().mediaFailures.audio).toEqual({ path: '/gone.mp3', reason: 'not-found' });
    expect(store.getState().mediaFailures.background).toBeNull();
  });

  it('does not keep the failure list inside the document', () => {
    const store = setup();
    store.getState().loadDocument({ project: withAudio(), path: null, mediaFailures: [] });
    expect(store.getState().document).not.toHaveProperty('mediaFailures');
  });

  it('forgets the reason when the audio reference changes', async () => {
    const store = setup();
    store.getState().loadDocument({ project: withAudio(), path: null, mediaFailures: [{ channel: 'audio', path: '/gone.mp3', reason: 'too-large' }] });
    await flush();
    store.getState().setAudio({ path: '/other.mp3', name: 'other.mp3', durationMs: 1000 }, 'lumachord://file/other');

    expect(store.getState().mediaFailures.audio).toBeNull();
    expect(store.getState().mediaMissing.audio).toBe(false);
  });

  it('clears stale reasons on the next document', () => {
    const store = setup();
    store.getState().loadDocument({ project: withAudio(), path: null, mediaFailures: [{ channel: 'audio', path: '/gone.mp3', reason: 'unreadable' }] });
    store.getState().loadDocument({ project: createEmptyProject('2026-01-01T00:00:00.000Z', 'q'), path: null });
    expect(store.getState().mediaFailures).toEqual({ audio: null, background: null });
  });
});

describe('restoreDocument', () => {
  it('loads the recovered document as unsaved work, with no undo history', () => {
    const api = { ...createMockApi(), setDocumentState: vi.fn(async () => {}) };
    const store = createChordStore(api);
    const document = { project: createEmptyProject('2026-01-01T00:00:00.000Z', 'r'), path: '/songs/r.lumachord' };

    store.getState().restoreDocument(document);

    expect(store.getState().dirty).toBe(true);
    expect(store.getState().document).toBe(document);
    expect(store.getState().canUndo).toBe(false);
    expect(api.setDocumentState).toHaveBeenCalledWith({ title: document.project.title, path: '/songs/r.lumachord', dirty: true });
  });

  it('starts a new document session like any load', () => {
    const store = createChordStore(createMockApi());
    const before = store.getState().getDocumentSession();
    store.getState().restoreDocument({ project: createEmptyProject('2026-01-01T00:00:00.000Z', 'r'), path: null });
    expect(store.getState().getDocumentSession()).toBe(before + 1);
  });
});
