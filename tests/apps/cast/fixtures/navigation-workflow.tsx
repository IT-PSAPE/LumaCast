import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { vi } from 'vitest';
import type { AppSnapshot } from '@lumacast/protocol';
import { ObservabilityPortProvider } from '../../../../apps/cast/renderer/contexts/observability-port';
import type { PlaylistItemEntry, PlaylistSeparator, Slide } from '@lumacast/composition';

const stamp = { createdAt: '', updatedAt: '' };
export const presentation = { type: 'presentation', id: 'deck' } as const;
export const lyric = { type: 'lyric', id: 'song' } as const;
export const playlist = { id: 'list', name: 'Sunday', icon: null, order: 0, ...stamp };
export const otherPlaylist = { id: 'other', name: 'Evening', icon: null, order: 1, ...stamp };

function item(id: string, playlistId: string, type: 'presentation' | 'lyric', itemId: string, order: number): PlaylistItemEntry {
  return {
    id, playlistId, kind: 'item', reference: { type, itemId },
    presentationId: type === 'presentation' ? itemId : null,
    lyricId: type === 'lyric' ? itemId : null, order, ...stamp,
  };
}
export const deckRow = item('deck-row', 'list', 'presentation', 'deck', 0);
export const songRow = item('song-row', 'list', 'lyric', 'song', 2);
export const duplicateRow = item('duplicate', 'list', 'presentation', 'deck', 3);
export const separator: PlaylistSeparator = {
  id: 'divider', playlistId: 'list', kind: 'separator', label: 'Part two', colorKey: null, order: 1, ...stamp,
};

export function makeSlide(id: string, order: number, type: 'presentation' | 'lyric' = 'presentation'): Slide {
  return {
    id, order, kind: type, backgroundSource: 'local',
    presentationId: type === 'presentation' ? 'deck' : null,
    lyricId: type === 'lyric' ? 'song' : null,
    presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null,
    width: 1920, height: 1080, notes: '', ...stamp,
  };
}
export const firstSlide = makeSlide('first', 0);
export const secondSlide = makeSlide('second', 1);
export const songSlide = makeSlide('verse', 0, 'lyric');

export function makeSnapshot(): AppSnapshot {
  return {
    presentations: [{ id: 'deck', title: 'Welcome', order: 0, ...stamp }],
    lyrics: [{ id: 'song', title: 'Morning', blankSlideMode: 'both', order: 0, ...stamp }],
    slides: [firstSlide, secondSlide, songSlide], slideElements: [], mediaAssets: [], overlays: [],
    presentationThemes: [], lyricThemes: [], overlayThemes: [], stages: [], cues: [], automations: [], triggerBindings: [],
    playlists: [playlist, otherPlaylist], playlistEntries: [duplicateRow, songRow, separator, deckRow],
  };
}

interface TestCast {
  snapshot: AppSnapshot;
  setSnapshot: (snapshot: AppSnapshot) => void;
  mutatePatch: (call: () => Promise<AppSnapshot>) => Promise<AppSnapshot>;
  runOperation: <T>(label: string, operation: () => Promise<T>) => Promise<T>;
  setStatusText: (text: string) => void;
}
/** Every event the providers under test recorded. */
export const recordEvent = vi.fn();
const OBSERVABILITY = { record: recordEvent };
const CastContext = createContext<TestCast | null>(null);
export function useTestCast() {
  const cast = useContext(CastContext);
  if (!cast) throw new Error('Missing test cast');
  return cast;
}
export function TestCastProvider({ children, initialSnapshot }: { children: ReactNode; initialSnapshot?: AppSnapshot }) {
  const [snapshot, setSnapshot] = useState(() => initialSnapshot ?? makeSnapshot());
  const [status, setStatusText] = useState('');
  const mutatePatch = useCallback(async (call: () => Promise<AppSnapshot>) => {
    const next = await call();
    setSnapshot(next);
    return next;
  }, []);
  const runOperation = useCallback(async <T,>(_label: string, operation: () => Promise<T>) => operation(), []);
  const value = useMemo(() => ({ snapshot, setSnapshot, mutatePatch, runOperation, setStatusText, status }), [snapshot, mutatePatch, runOperation, status]);
  return <CastContext.Provider value={value}><ObservabilityPortProvider port={OBSERVABILITY}>{children}</ObservabilityPortProvider></CastContext.Provider>;
}
