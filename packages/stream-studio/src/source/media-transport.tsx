import { useContext, type ReactNode } from 'react';
import { OverlayStackContext, Toolbar } from '@lumacast/ui';

export function formatMediaTime(seconds: number): string {
  if (seconds === Infinity) return 'LIVE';
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}

/** The playback buttons of one source. While the group itself has focus, Space plays and pauses. */
export function MediaTransport({ shortcutId, label, title, onToggle, children }: {
  shortcutId: string;
  label: string;
  title: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  const overlays = useContext(OverlayStackContext);
  return <Toolbar.Group tabIndex={-1} data-shortcut-panel="stream-media" data-shortcut-id={shortcutId} aria-keyshortcuts="Space"
    label={label} className="outline-none" title={title} data-testid="stage-media-transport"
    onKeyDown={(event) => {
      if (event.key !== ' ' || event.defaultPrevented) return;
      if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
        || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.getModifierState('AltGraph')
        || overlays?.stack.length) {
        event.preventDefault();
        return;
      }
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (event.currentTarget !== document.activeElement) return;
      onToggle();
    }}>
    {children}
  </Toolbar.Group>;
}
