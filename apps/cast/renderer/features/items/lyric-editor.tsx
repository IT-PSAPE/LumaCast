import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import { useNavigation } from '../../contexts/navigation-context';
import { LyricEditorModal } from './lyric-editor-modal';
import type { LyricEditorMode } from './use-lyric-editor-document';

interface LyricEditorContextValue {
  /** Edits the current song. Does nothing when the current item is not a lyric. */
  open: () => void;
  /** Starts a new song. Nothing is created until it is saved. */
  openNew: () => void;
  close: () => void;
}

const LyricEditorContext = createContext<LyricEditorContextValue | null>(null);

export function useLyricEditor(): LyricEditorContextValue {
  const ctx = useContext(LyricEditorContext);
  if (!ctx) throw new Error('useLyricEditor must be used within LyricEditorProvider');
  return ctx;
}

// Owns the lyric editor so it can be opened from anywhere: the deck toolbar,
// the library and playlist menus, File > New Lyric. The editor reads the
// current deck item from navigation context when it edits, so callers pass no id.
export function LyricEditorProvider({ children }: { children: ReactNode }) {
  const { currentItemRef } = useNavigation();
  const currentItemRefRef = useLatest(currentItemRef);
  const [session, setSession] = useState<{ mode: LyricEditorMode; key: number } | null>(null);
  const sessionCount = useRef(0);

  // The application menu and the assistant still work over an open editor. Opening again keeps the one
  // that is there, so it can never throw away lyrics that are not saved yet.
  const start = useCallback((mode: LyricEditorMode) => {
    sessionCount.current += 1;
    const key = sessionCount.current;
    setSession((current) => current ?? { mode, key });
  }, []);
  const open = useCallback(() => {
    if (currentItemRefRef.current?.type === 'lyric') start('edit');
  }, [currentItemRefRef, start]);
  const openNew = useCallback(() => start('new'), [start]);
  const close = useCallback(() => setSession(null), []);
  const value = useMemo<LyricEditorContextValue>(() => ({ open, openNew, close }), [open, openNew, close]);

  return (
    <LyricEditorContext.Provider value={value}>
      {children}
      {session ? <LyricEditorModal key={session.key} mode={session.mode} onClose={close} /> : null}
    </LyricEditorContext.Provider>
  );
}
