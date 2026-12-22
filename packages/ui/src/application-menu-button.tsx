import { useRef, useState, type MouseEvent } from 'react';
import { Button } from './button';
import { List } from './icons';
import { detectWindowChromePlatform } from './window-chrome';

export interface ApplicationMenuButtonProps {
  /** Pops up the native application menu at this point (CSS pixels) and resolves once it closes. */
  onOpen: (x: number, y: number) => Promise<void>;
}

/**
 * Title-bar button for the native application menu on Windows and Linux, where
 * the custom title bar hides the menu bar. Renders nothing on macOS. It carries
 * its own `no-drag` region, so it also works in a `draggable` Start.
 */
export function ApplicationMenuButton({ onOpen }: ApplicationMenuButtonProps) {
  const [open, setOpen] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  if (detectWindowChromePlatform() === 'darwin') return null;

  async function showMenu(event: MouseEvent<HTMLButtonElement>) {
    if (open) return;
    const button = event.currentTarget;
    const rect = button.getBoundingClientRect();
    // Cut, Copy and Paste act on the focused field, so give focus back to it.
    // Pointer clicks never take it: mouse down is prevented below.
    if (document.activeElement === button && previousFocus.current?.isConnected) {
      previousFocus.current.focus({ preventScroll: true });
    }
    setOpen(true);
    try {
      await onOpen(rect.left, rect.bottom + 2);
    } catch (error) {
      console.error('[menu] could not open the application menu', error);
    } finally {
      setOpen(false);
    }
  }

  return (
    <Button.Icon
      variant="ghost"
      label="Application menu"
      title="Application menu"
      aria-haspopup="menu"
      aria-expanded={open}
      data-popup-open={open ? '' : undefined}
      className="[-webkit-app-region:no-drag]"
      onFocus={({ relatedTarget }) => {
        previousFocus.current = relatedTarget instanceof HTMLElement ? relatedTarget : null;
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={showMenu}
    >
      <List aria-hidden="true" />
    </Button.Icon>
  );
}
