import type { MenuEntry } from '@lumacast/ui';

/** Viewport classes that make a ScrollArea's content a full-height flex column (notices centre, lists scroll). */
export const DOCK_BODY_VIEWPORT = '[&>div]:flex [&>div]:min-h-full [&>div]:min-w-0 [&>div]:flex-col [&>div]:gap-1 [&>div]:p-1';

// The content region takes the free width and its decorative icon sits in a 24px slot.
export const STREAM_DOCK_HEADER_CLASS = [
  'stream-dock-header cursor-grab select-none gap-1',
  '[&>div:first-child]:min-w-0 [&>div:first-child]:flex-auto [&>div:first-child]:gap-1',
].join(' ');
export const STREAM_DOCK_ACTIONS_CLASS = 'stream-dock-header__actions';

export function dockMenuEntries(title: string, menuItems: MenuEntry[], onHide: () => void): MenuEntry[] {
  const defaultMenuItems: MenuEntry[] = [...menuItems];
  if (defaultMenuItems.length > 0) defaultMenuItems.push({ separator: true });
  defaultMenuItems.push({ id: 'dock.hide', label: `Hide ${title}`, onSelect: onHide });
  return defaultMenuItems;
}
