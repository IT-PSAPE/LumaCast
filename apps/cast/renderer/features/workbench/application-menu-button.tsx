import { useRef, useState, type MouseEvent } from 'react';
import { Button, List } from '@lumacast/ui';
import { castApi, guarded } from '@renderer/runtime/cast-gateway';

/** Open Electron's live menu so submenus, shortcuts and enabled states stay in sync. */
export function ApplicationMenuButton() {
  const [open, setOpen] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);

  async function showMenu(event: MouseEvent<HTMLButtonElement>) {
    if (open) return;
    const button = event.currentTarget;
    const rect = button.getBoundingClientRect();
    // Keyboard users may have tabbed here from the edit target. Pointer clicks
    // leave the selection in place by preventing focus on mouse down.
    if (document.activeElement === button && previousFocus.current?.isConnected) {
      previousFocus.current.focus({ preventScroll: true });
    }
    setOpen(true);
    try {
      await guarded('Open application menu', () => castApi.popupInlineWindowMenu('application-menu', {
        x: rect.left,
        y: rect.bottom + 2,
      }));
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
      data-shortcuts-scope="ignore"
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
