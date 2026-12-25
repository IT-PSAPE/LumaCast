import { Check, X } from './icons';
import { useCallback, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ContextMenu, menuItemClasses } from './context-menu';

// A data-driven menu description shared by every point-anchored context menu
// and the app menu bar: both render the same `MenuEntry[]` shape through
// `MenuEntries`, so a menu built for one reads naturally as the other.

export interface MenuItem {
  id: string;
  label: string;
  /** Decorative leading glyph, shown beside the label (hidden from assistive tech). */
  icon?: ReactNode;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  /** Whether selecting this item dismisses the menu. Defaults to true. */
  closeOnSelect?: boolean;
  onSelect?: () => void;
  /** Shows a small × at the end of the row. Delete does the same while the row is highlighted. The menu stays open. */
  onRemove?: () => void;
  children?: MenuEntry[];
}

export type MenuEntry = MenuItem | { separator: true } | { heading: string };

export interface MenubarMenu {
  id: string;
  label: string;
  entries: MenuEntry[];
}

function isSeparatorEntry(entry: MenuEntry): entry is { separator: true } {
  return 'separator' in entry;
}

function isHeadingEntry(entry: MenuEntry): entry is { heading: string } {
  return 'heading' in entry;
}

function entryRowClassName(danger: boolean | undefined, disabled: boolean | undefined) {
  return menuItemClasses(danger ? 'destructive' : 'default', disabled ?? false);
}

/** Delete takes a removable row away. */
function removeKeys({ onRemove, disabled }: MenuItem) {
  if (!onRemove || disabled) return {};
  return {
    'aria-keyshortcuts': 'Delete',
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      event.preventDefault();
      event.stopPropagation();
      onRemove();
    },
  };
}

function EntryLabel({ item }: { item: MenuItem }) {
  return (
    <>
      {item.icon ? <span aria-hidden="true" className="flex size-icon-md shrink-0 items-center justify-center [&>img]:size-icon-md [&>svg]:size-icon-md">{item.icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.shortcut ? <span className="ml-3 shrink-0 whitespace-nowrap text-caption tracking-wide text-tertiary">{item.shortcut}</span> : null}
      {item.checked ? <Check aria-hidden="true" className="size-icon-sm shrink-0" /> : null}
      {item.onRemove ? (
        // A row can hold no second button, so for the keyboard and assistive tech it is Delete on the row.
        <span
          aria-hidden="true"
          title="Remove"
          data-menu-remove=""
          className="-my-1 -mr-1 ml-1 flex size-5 shrink-0 items-center justify-center rounded-control text-tertiary hover:bg-surface-pressed hover:text-primary"
          onMouseUp={(event) => event.stopPropagation()}
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); item.onRemove?.(); }}
        >
          <X className="size-icon-sm" />
        </span>
      ) : null}
    </>
  );
}

export interface MenuEntriesProps {
  entries: MenuEntry[];
  onClose?: () => void;
}

/**
 * Renders a `MenuEntry[]` as items/separators/headings/submenus, using the
 * same `ContextMenu.Item`/`.Separator`/`.Submenu` parts whether it sits inside
 * a point-anchored `ContextMenu.Root` (via `PointContextMenu`) or inside a
 * plain Base UI `Menu.Root` (a `Menubar` dropdown) — `ContextMenu.Submenu`'s
 * flyout degrades gracefully with no `ContextMenu.Root` ancestor.
 */
export function MenuEntries({ entries, onClose }: MenuEntriesProps) {
  return (
    <>
      {entries.map((entry, index) => {
        if (isSeparatorEntry(entry)) {
          return <ContextMenu.Separator key={`separator-${index}`} />;
        }

        if (isHeadingEntry(entry)) {
          return (
            <div
              key={`heading-${index}`}
              className="select-none px-2 pb-1 pt-1.5 text-annotation uppercase text-tertiary"
            >
              {entry.heading}
            </div>
          );
        }

        if (entry.children && entry.children.length > 0) {
          return (
            <ContextMenu.Submenu key={entry.id} label={entry.label} disabled={entry.disabled}>
              <MenuEntries entries={entry.children} onClose={onClose} />
            </ContextMenu.Submenu>
          );
        }

        const closeOnSelect = entry.closeOnSelect ?? true;

        if (entry.checked !== undefined) {
          // A checked item owns its state externally (the `checked` prop), so
          // `onCheckedChange` only reports the toggle upward — it never
          // flips local state itself (base-ui's internal `setChecked` is a
          // no-op while `checked` is controlled).
          return (
            <Menu.CheckboxItem
              key={entry.id}
              {...removeKeys(entry)}
              checked={entry.checked}
              disabled={entry.disabled}
              closeOnClick={closeOnSelect}
              render={<button type="button" />}
              nativeButton
              className={entryRowClassName(entry.danger, entry.disabled)}
              onCheckedChange={() => {
                entry.onSelect?.();
                if (closeOnSelect) onClose?.();
              }}
            >
              <EntryLabel item={entry} />
            </Menu.CheckboxItem>
          );
        }

        return (
          <ContextMenu.Item
            key={entry.id}
            {...removeKeys(entry)}
            closeOnSelect={closeOnSelect}
            disabled={entry.disabled}
            variant={entry.danger ? 'destructive' : 'default'}
            onSelect={() => {
              entry.onSelect?.();
              if (closeOnSelect) onClose?.();
            }}
          >
            <EntryLabel item={entry} />
          </ContextMenu.Item>
        );
      })}
    </>
  );
}

export interface PointContextMenuProps {
  open: boolean;
  position: { x: number; y: number } | null;
  entries: MenuEntry[];
  label: string;
  onClose: () => void;
}

/** A right-click menu anchored to a point, rendered from a `MenuEntry[]` description. */
export function PointContextMenu({ open, position, entries, label, onClose }: PointContextMenuProps) {
  if (!open || !position) return null;

  return (
    <ContextMenu.Root open={open} position={position} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <ContextMenu.Portal>
        <ContextMenu.Menu aria-label={label}>
          <MenuEntries entries={entries} onClose={onClose} />
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

export interface PointContextMenuTrigger {
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

export interface UsePointContextMenuResult {
  open: boolean;
  position: { x: number; y: number } | null;
  show: (event: PointContextMenuTrigger) => void;
  close: () => void;
}

/** State for a `PointContextMenu`: `show` opens it at an event's pointer position, `close` dismisses it. */
export function usePointContextMenu(): UsePointContextMenuResult {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);

  const show = useCallback((event: PointContextMenuTrigger) => {
    event.preventDefault();
    setPosition({ x: event.clientX, y: event.clientY });
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setPosition(null);
  }, []);

  return { open, position, show, close };
}
