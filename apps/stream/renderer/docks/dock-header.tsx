import type { ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { DropdownMenu, Panel, Button, type MenuEntry } from '@lumacast/ui';

/** Viewport classes that make a ScrollArea's content a full-height flex column (notices centre, lists scroll). */
export const DOCK_BODY_VIEWPORT = '[&>div]:flex [&>div]:min-h-full [&>div]:min-w-0 [&>div]:flex-col [&>div]:gap-1 [&>div]:p-1';

// The title group (first child) takes the free width and its decorative icon sits in a 24px slot.
const HEADER_CLASS = [
  'stream-dock-header cursor-grab select-none box-border h-[35px]! min-h-[35px]! gap-1! p-1!',
  '[&>div:first-child]:min-w-0 [&>div:first-child]:flex-auto [&>div:first-child]:gap-1',
  '[&>div:first-child>span[aria-hidden=true]]:inline-flex [&>div:first-child>span[aria-hidden=true]]:size-6 [&>div:first-child>span[aria-hidden=true]]:shrink-0 [&>div:first-child>span[aria-hidden=true]]:items-center [&>div:first-child>span[aria-hidden=true]]:justify-center',
  '[&>div:first-child>span[aria-hidden=true]>svg]:size-4',
].join(' ');

export interface DockHeaderProps {
  title: string;
  icon?: ReactNode;
  titleSuffix?: ReactNode;
  actions?: ReactNode;
  menuItems?: MenuEntry[];
  onHide: () => void;
  /** Supplies a caller-owned menu trigger for complex menus rendered alongside the header. */
  menuTrigger?: ReactNode;
}

export function DockHeader({
  title,
  icon,
  titleSuffix,
  actions,
  menuItems = [],
  onHide,
  menuTrigger,
}: DockHeaderProps) {
  const actionLabel = `${title} actions`;
  const defaultMenuItems: MenuEntry[] = [...menuItems];
  if (defaultMenuItems.length > 0) defaultMenuItems.push({ separator: true });
  defaultMenuItems.push({ id: 'dock.hide', label: `Hide ${title}`, onSelect: onHide });

  const headerActions = (
    <>
      {actions}
      {menuTrigger !== undefined
        ? menuTrigger
        : <DropdownMenu
            trigger={(
              <Button.Icon
                variant="ghost"
                size="md"
                label={actionLabel}
              >
                <MoreHorizontal />
              </Button.Icon>
            )}
            entries={defaultMenuItems}
            align="end"
          />}
    </>
  );

  return (
    <Panel.Header data-dock-handle className={HEADER_CLASS}>
      <Panel.HeaderTitle icon={icon} className="stream-dock-header__title flex min-w-0 items-center gap-1 overflow-visible whitespace-normal text-xs font-medium leading-4 text-clip">
        <span className="stream-dock-header__title-text min-w-0 shrink truncate">{title}</span>
        {titleSuffix != null && <span className="stream-dock-header__title-suffix shrink-0">{titleSuffix}</span>}
      </Panel.HeaderTitle>
      <Panel.HeaderActions className="stream-dock-header__actions gap-1 [&>button]:inline-flex [&>button]:size-7 [&>button]:min-w-7 [&>button]:shrink-0 [&>button]:items-center [&>button]:justify-center [&>button]:p-0">{headerActions}</Panel.HeaderActions>
    </Panel.Header>
  );
}
