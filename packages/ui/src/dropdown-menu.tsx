import { useCallback, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { cn } from './cn';
import { ContextMenu } from './context-menu';
import { MenuEntries, type MenuEntry, type MenuItem } from './menu-entries';
import { OVERLAY_SURFACE_CLASSES, useOverlayContainer, useOverlayStackEntry } from './overlay';

const VIEWPORT_PADDING = 8;

export interface DropdownMenuRenderProps {
  /** Dismisses the menu (and restores focus to the trigger). */
  close: () => void;
}

/** Body of the menu: exactly one of `entries` or `children`; passing both is a type error. */
export type DropdownMenuContent =
  | { entries: MenuEntry[]; children?: never }
  | { entries?: never; children: ReactNode | ((props: DropdownMenuRenderProps) => ReactNode) };

export type DropdownMenuProps = DropdownMenuContent & {
  /** The button that opens the menu. Cloned via `render`, never wrapped. */
  trigger: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  disabled?: boolean;
  /** Controlled open state; omit for uncontrolled. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Explicit popup name; otherwise the trigger supplies its accessible name. */
  label?: string;
  /** Make the panel at least as wide as the trigger and lift the default max width (select-like pickers). */
  matchTriggerWidth?: boolean;
  /** Whether closing gives the focus back to the trigger, asked at that moment. Say no when a row opened something that takes it. */
  returnFocus?: () => boolean;
  className?: string;
};

/**
 * A click-to-open menu anchored to its trigger element by Base UI's positioner
 * (so `align="end"` right-aligns to the trigger). Base UI's `Menu.Trigger`
 * supplies `aria-haspopup="menu"`, `aria-expanded` and `aria-controls`, plus
 * Enter/Space/Arrow opening, Escape-and-refocus, roving focus and typeahead.
 * Rows render through `MenuEntries`, identical to `ContextMenu` and `Menubar`.
 *
 * Pass `entries` (the default, keeps every menu looking alike) OR `children`
 * (a node, or `({ close }) => node`) for presentational content: icons,
 * headings, descriptions, static preview rows, or hand-built items. Both
 * render on the same surface.
 *
 * Compose rows with `DropdownMenu.Item`, `.Separator`, `.Submenu` and `.Row`.
 *
 * A focusable form control (a volume slider, a small input) belongs inside
 * `DropdownMenu.Row`, which is a labelled `role="group"` that keeps the
 * control's keys (arrows, Home/End, typing) away from the menu's roving focus
 * while Escape and Tab still reach the menu. Control-heavy panels with many
 * fields still belong in `Popover`.
 */
function Root({
  trigger,
  entries,
  children,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  disabled = false,
  open,
  onOpenChange,
  label,
  matchTriggerWidth = false,
  returnFocus,
  className,
}: DropdownMenuProps) {
  const isControlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const resolvedOpen = isControlled ? open : uncontrolledOpen;
  const { zIndex } = useOverlayStackEntry(resolvedOpen);
  const container = useOverlayContainer();

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (!isControlled) setUncontrolledOpen(nextOpen);
    onOpenChange?.(nextOpen);
  }, [isControlled, onOpenChange]);

  const close = () => { handleOpenChange(false); };

  return (
    <Menu.Root modal={false} open={resolvedOpen} onOpenChange={handleOpenChange}>
      <Menu.Trigger render={trigger} disabled={disabled} />
      <Menu.Portal container={container}>
        <Menu.Positioner
          side={side}
          align={align}
          sideOffset={sideOffset}
          positionMethod="fixed"
          collisionPadding={VIEWPORT_PADDING}
          className="pointer-events-none outline-hidden"
          style={{ zIndex }}
        >
          <Menu.Popup
            finalFocus={returnFocus}
            {...(label !== undefined ? { 'aria-label': label, 'aria-labelledby': undefined } : {})}
            className={cn(OVERLAY_SURFACE_CLASSES, matchTriggerWidth && 'min-w-(--anchor-width) max-w-none', className)}
          >
            {entries
              ? <MenuEntries entries={entries} />
              : typeof children === 'function' ? children({ close }) : children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface DropdownMenuItemProps extends Omit<MenuItem, 'id' | 'children'> {
  /** Stable key; defaults to the label. */
  id?: string;
}

/** A single selectable row, styled identically to `entries` rows. Must sit inside a `DropdownMenu`. */
function Item({ id, label, ...rest }: DropdownMenuItemProps) {
  return <MenuEntries entries={[{ id: id ?? label, label, ...rest }]} />;
}

function Separator() {
  return <ContextMenu.Separator />;
}

export interface DropdownMenuSubmenuProps {
  label: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}

/** A flyout submenu; its children are `DropdownMenu.Item`/`.Separator`/`.Row`. */
function Submenu({ label, disabled, children }: DropdownMenuSubmenuProps) {
  return <ContextMenu.Submenu label={label} disabled={disabled}>{children}</ContextMenu.Submenu>;
}

export interface DropdownMenuRowProps {
  /** Accessible name of the row (e.g. "Volume"). Required: a group without a name is mute. */
  label: string;
  className?: string;
  children: ReactNode;
}

const KEYS_LEFT_TO_MENU = new Set(['Escape', 'Tab']);

/** Hosts an arbitrary control (slider, input) in the menu without it fighting the menu's keyboard navigation. */
function Row({ label, className, children }: DropdownMenuRowProps) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- keydown handler only stops menu type-ahead from stealing keys typed into the hosted control
    <div
      role="group"
      aria-label={label}
      className={cn('px-2 py-1.5 text-body-sm text-secondary', className)}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (!KEYS_LEFT_TO_MENU.has(event.key)) event.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

export const DropdownMenu = Object.assign(Root, { Item, Separator, Submenu, Row });
