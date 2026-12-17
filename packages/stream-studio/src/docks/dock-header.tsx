import type { MenuEntry } from '@lumacast/ui';

/** Viewport classes that make a ScrollArea's content a full-height flex column (notices centre, lists scroll). */
export const DOCK_BODY_VIEWPORT = '[&>div]:flex [&>div]:min-h-full [&>div]:min-w-0 [&>div]:flex-col [&>div]:gap-1 [&>div]:p-1';

export function dockMenuEntries(title: string, menuItems: MenuEntry[], onHide: () => void): MenuEntry[] {
  const defaultMenuItems: MenuEntry[] = [...menuItems];
  if (defaultMenuItems.length > 0) defaultMenuItems.push({ separator: true });
  defaultMenuItems.push({ id: 'dock.hide', label: `Hide ${title}`, onSelect: onHide });
  return defaultMenuItems;
}
