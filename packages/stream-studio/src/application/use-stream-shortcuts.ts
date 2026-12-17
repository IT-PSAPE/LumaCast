import { useEffect } from 'react';
import { useStreamStudio } from './stream-studio-context';

/**
 * Turns the studio's in-window keyboard shortcuts on (undo and redo, copy, paste and delete a source, nudge and
 * resize with the arrow keys, transform keys, Ctrl+Shift+R, Ctrl+Comma) while the calling component is mounted and
 * `enabled`. An app that shares its window with other modes calls this only where the Stream mode is shown.
 * Global hotkeys registered with the operating system are not affected: they belong to the provider.
 */
export function useStreamShortcuts({ enabled = true }: { enabled?: boolean } = {}): void {
  const { setWindowShortcutsEnabled } = useStreamStudio();
  useEffect(() => {
    setWindowShortcutsEnabled(enabled);
    return () => setWindowShortcutsEnabled(false);
  }, [enabled, setWindowShortcutsEnabled]);
}
