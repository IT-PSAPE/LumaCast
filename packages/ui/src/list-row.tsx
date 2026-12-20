import { Children, isValidElement, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import { cn } from './cn';
import { cv } from './cv';

// A selectable list/nav row: leading icon, truncating label, meta, actions.
//
// Nested-interactive rule: the row is a container <div>. The clickable surface
// (button / a / role=button div) holds Leading, Label and Meta only. Actions
// are rendered as a SIBLING of that surface, never inside it, so a button in
// Actions is never a descendant of another button/link, and its clicks and
// keys cannot reach the row's handler. Both are in tab order. Actions are
// hidden until hover/focus-within for pointer users but stay in the tab order
// (opacity, not display/visibility), so keyboard users reach them.

type Density = 'compact' | 'comfortable';

/**
 * Props for the focusable surface itself: role, tabIndex, aria-*, data-*, drag
 * and context-menu handlers (the spread of `useContextMenuTrigger()` or
 * dnd-kit's attributes + listeners). `onKeyDown` runs before the row's own
 * Enter/Space activation, and a handler that calls `preventDefault` suppresses
 * it. `className` is merged. Passing `'aria-current'` (even `undefined`) replaces the
 * row's own `aria-current` (e.g. a treeitem that exposes `aria-selected` instead). Other `undefined` values are ignored, so a hook that
 * returns `tabIndex: undefined` does not clear the row's own tab stop.
 */
export type ListRowSurfaceProps = HTMLAttributes<HTMLElement> & { [key: `data-${string}`]: string | undefined };

export interface ListRowProps {
  selected?: boolean;
  disabled?: boolean;
  density?: Density;
  /** `hover`: actions fade in on hover, focus-within or selection (always keyboard reachable). `always`: always visible. Default `hover`. */
  actions?: 'hover' | 'always';
  /** Element of the clickable surface. `div` renders role="button" when `onClick` is set. */
  as?: 'div' | 'button' | 'a';
  /** Only used with `as="a"`. */
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  'aria-label'?: string;
  'aria-expanded'?: boolean;
  title?: string;
  /** Id(s) of the element(s) describing the row, set on the clickable surface. */
  'aria-describedby'?: string;
  /** Ref to the clickable surface element (the button / link / role=button div). */
  surfaceRef?: Ref<HTMLElement>;
  /** Extra props for the clickable surface (the single tab stop). See `ListRowSurfaceProps`. */
  surfaceProps?: ListRowSurfaceProps;
  className?: string;
  children: ReactNode;
}
export interface ListRowPartProps {
  className?: string;
  children: ReactNode;
}

const rowStyles = cv({
  base: 'group/row relative flex min-w-0 items-center gap-1 rounded-control transition-colors motion-reduce:transition-none',
  variants: {
    density: { compact: 'min-h-row-sm pr-1', comfortable: 'min-h-row-md pr-1.5' },
    selected: {
      true: 'bg-surface-selected text-primary',
      false: 'text-secondary hover:bg-surface-hover',
    },
    disabled: { true: 'opacity-50', false: '' },
  },
  defaultVariants: { density: 'comfortable', selected: false, disabled: false },
});

const surfaceStyles = cv({
  base: 'flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-control text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring',
  variants: {
    density: { compact: 'pl-1.5', comfortable: 'pl-2' },
    interactive: { true: 'cursor-pointer', false: '' },
    disabled: { true: 'cursor-not-allowed', false: '' },
  },
});

function Leading({ className, children }: ListRowPartProps) {
  return <span className={cn('inline-flex shrink-0 items-center gap-1 text-tertiary', className)}>{children}</span>;
}

function Content({ className, children }: ListRowPartProps) {
  // A selected row strengthens its label parts (Label.*) automatically, as Tile.Caption does.
  return <span className={cn('flex min-w-0 flex-1 flex-col justify-center group-data-[selected]/row:[&_[class*=label-]]:font-semibold', className)}>{children}</span>;
}

function Trailing({ className, children }: ListRowPartProps) {
  return <span className={cn('inline-flex shrink-0 items-center gap-1 text-tertiary', className)}>{children}</span>;
}

function Actions(_props: ListRowPartProps): ReactElement | null {
  // Slot marker: Root renders it outside the clickable surface.
  return null;
}

function Root({ selected = false, disabled = false, density = 'comfortable', actions: actionsMode = 'hover', as = 'div', href, onClick, 'aria-label': ariaLabel, 'aria-expanded': ariaExpanded, title, 'aria-describedby': describedBy, surfaceRef, surfaceProps, className, children }: ListRowProps) {
  const { onKeyDown: surfaceKeyDown, className: surfaceExtraClass, ...surfaceRest } = surfaceProps ?? {};
  const extra = Object.fromEntries(Object.entries(surfaceRest).filter(([, value]) => value !== undefined));
  const surface: ReactNode[] = [];
  let actions: ReactNode = null;
  let actionsClassName: string | undefined;
  for (const child of Children.toArray(children)) {
    if (isValidElement<ListRowPartProps>(child) && child.type === Actions) {
      actions = child.props.children;
      actionsClassName = child.props.className;
    } else {
      surface.push(child);
    }
  }

  const surfaceClass = surfaceStyles({ density, interactive: Boolean(onClick) || as !== 'div', disabled });
  const common = { ref: surfaceRef as Ref<never>, 'aria-label': ariaLabel, 'aria-expanded': ariaExpanded, title, 'aria-describedby': describedBy, 'aria-current': surfaceProps && 'aria-current' in surfaceProps ? surfaceProps['aria-current'] : selected ? ('true' as const) : undefined, className: cn(surfaceClass, surfaceExtraClass) };

  let surfaceEl: ReactElement;
  if (as === 'button') {
    surfaceEl = (
      <button type="button" disabled={disabled} onClick={onClick} {...common} {...extra} onKeyDown={(event) => {
        surfaceKeyDown?.(event);
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')
          && (event.repeat || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) {
          event.preventDefault();
        }
      }}>
        {surface}
      </button>
    );
  } else if (as === 'a') {
    surfaceEl = (
      <a
        href={disabled ? undefined : href}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : undefined}
        onClick={disabled ? (event) => event.preventDefault() : onClick}
        {...common}
        {...extra}
        onKeyDown={(event) => {
          surfaceKeyDown?.(event);
          if (event.target === event.currentTarget && event.key === 'Enter'
            && (event.repeat || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) {
            event.preventDefault();
          }
        }}
      >
        {surface}
      </a>
    );
  } else if (onClick) {
    surfaceEl = (
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : onClick}
        {...common}
        {...extra}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          surfaceKeyDown?.(event);
          if (event.defaultPrevented || disabled || event.target !== event.currentTarget) return;
          if ((event.key === 'Enter' || event.key === ' ') && !event.repeat && !event.nativeEvent.isComposing
            && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        {surface}
      </div>
    );
  } else {
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- composed tree and drag rows provide their role and focus behavior through surfaceProps.
    surfaceEl = <div {...common} {...extra} onKeyDown={surfaceKeyDown}>{surface}</div>;
  }

  return (
    <div data-selected={selected ? '' : undefined} data-disabled={disabled ? '' : undefined} className={rowStyles({ density, selected, disabled, className })}>
      {surfaceEl}
      {actions ? (
        <div
          className={cn(
            'flex shrink-0 items-center gap-1',
            actionsMode === 'hover' && 'opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 group-data-[selected]/row:opacity-100 motion-reduce:transition-none',
            actionsClassName,
          )}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export const ListRow = Object.assign(Root, { Leading, Content, Trailing, Actions });
