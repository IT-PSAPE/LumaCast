import { useEffect, useRef, useState, type MouseEventHandler } from 'react';
import type { InlineWindowMenuItem } from '@lumacast/protocol';
import { Button, List } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';

// Windows and Linux hide the native menu bar with the custom title bar, so menus render inline there.
const needsInlineMenu = castApi?.platform === 'win32' || castApi?.platform === 'linux';
const WINDOW_MENU_POPUP_OFFSET = 2;

// Menu buttons for the inline menu bar (Windows and Linux). Rendered inside WindowChrome.Start
// (already no-drag); each button opens the native Electron menu over IPC.
export function InlineMenuBar() {
  const [items, setItems] = useState<InlineWindowMenuItem[]>([]);
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!needsInlineMenu) return;
    const rememberFocus = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && !target.closest('[data-ui-region="inline-menu-bar"]')) previousFocus.current = target;
    };
    document.addEventListener('focusin', rememberFocus);
    return () => document.removeEventListener('focusin', rememberFocus);
  }, []);

  useEffect(() => {
    if (!needsInlineMenu) return;
    let cancelled = false;

    void castApi.getInlineWindowMenuItems().then((nextItems) => {
      if (cancelled) return;
      setItems(nextItems);
    }).catch((error) => {
      console.error('[InlineMenuBar]', error);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const hasMenuItems = needsInlineMenu && items.length > 0;

  async function handleOpenMenu(menuId: string, button: HTMLButtonElement) {
    const rect = button.getBoundingClientRect();

    // Keyboard navigation to the title bar must retain the workbench target.
    if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    setActiveMenuId(menuId);
    try {
      await castApi.popupInlineWindowMenu(menuId, {
        x: rect.left,
        y: rect.bottom + WINDOW_MENU_POPUP_OFFSET,
      });
    } finally {
      setActiveMenuId(null);
    }
  }

  const handleMenuButtonClick: MouseEventHandler<HTMLButtonElement> = (event) => {
    const itemId = event.currentTarget.dataset.menuId;
    if (itemId) void handleOpenMenu(itemId, event.currentTarget);
  };
  const retainWorkbenchFocus: MouseEventHandler<HTMLButtonElement> = (event) => { event.preventDefault(); };

  if (!hasMenuItems) return null;

  return (
    <div data-ui-region="inline-menu-bar" data-shortcuts-scope="ignore" className="flex h-full shrink-0 items-stretch">
      <Button.Icon variant="ghost" size="md" label="Application menu" aria-haspopup="menu" aria-expanded={activeMenuId === 'application-menu'}
        data-menu-id="application-menu"
        onClick={handleMenuButtonClick} onMouseDown={retainWorkbenchFocus} className="self-center min-[1100px]:hidden">
        <List aria-hidden="true" />
      </Button.Icon>
      <div className="hidden items-stretch min-[1100px]:flex">
        {items.map((item) => (
          <Button key={item.id} variant="ghost" size="md" data-menu-id={item.id}
            pressed={activeMenuId === item.id} onClick={handleMenuButtonClick} onMouseDown={retainWorkbenchFocus}>
            {item.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
