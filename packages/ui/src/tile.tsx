import { Children, isValidElement, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';

// A selectable card: a media area (thumbnail, preview) with an optional caption.
// `ListRow` is the single-line sibling; both follow the same nested-interactive
// rule. The card surface is ONE <button> holding Media and Caption only.
// `Tile.Overlay` content (a rating, a checkbox, a menu button) is rendered as a
// SIBLING of that button, absolutely positioned over the card, so controls in
// it are never descendants of another button and never trigger the card's click.
//
// Selection is exposed as `aria-pressed` (a toggle-style selectable item, e.g.
// a photo in a grid), not as a listbox option; wrap tiles in your own
// role="group" with a label when they form a set.

export interface TileProps {
  selected?: boolean;
  disabled?: boolean;
  /** Receives the click event, e.g. to read modifier keys for range/multi selection. */
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Accessible name of the card. Defaults to the visible Caption text. */
  'aria-label'?: string;
  /** Tab order of the card surface; pass `-1` in a roving-focus grid so only one tile is a tab stop. */
  tabIndex?: number;
  className?: string;
  children: ReactNode;
}

export interface TileMediaProps {
  /** CSS aspect-ratio, e.g. `4 / 3`. Defaults to `1 / 1`. */
  aspect?: string;
  className?: string;
  children: ReactNode;
}
export interface TilePartProps {
  className?: string;
  children: ReactNode;
}

const tileStyles = cv({
  base: 'group/tile relative flex min-w-0 flex-col overflow-hidden rounded-container border bg-secondary transition-colors motion-reduce:transition-none',
  variants: {
    selected: {
      true: 'border-brand ring-1 ring-brand',
      false: 'border-primary hover:border-secondary',
    },
    disabled: { true: 'opacity-50', false: '' },
  },
  defaultVariants: { selected: false, disabled: false },
});

function Media({ aspect = '1 / 1', className, children }: TileMediaProps) {
  return (
    <span className={cn('relative block w-full overflow-hidden bg-tertiary', className)} style={{ aspectRatio: aspect }}>
      {children}
    </span>
  );
}

function Caption({ className, children }: TilePartProps) {
  return <span className={cn('block min-w-0 truncate px-2 py-1.5 text-left label-xs text-secondary group-data-[selected]/tile:text-primary', className)}>{children}</span>;
}

function Overlay(_props: TilePartProps): ReactElement | null {
  // Slot marker: Root renders it outside the clickable surface.
  return null;
}

function Root({ selected = false, disabled = false, onClick, 'aria-label': ariaLabel, tabIndex, className, children }: TileProps) {
  const surface: ReactNode[] = [];
  const overlays: ReactElement<TilePartProps>[] = [];
  for (const child of Children.toArray(children)) {
    if (isValidElement<TilePartProps>(child) && child.type === Overlay) overlays.push(child);
    else surface.push(child);
  }
  return (
    <div data-selected={selected ? '' : undefined} data-disabled={disabled ? '' : undefined} className={tileStyles({ selected, disabled, className })}>
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        aria-pressed={selected}
        aria-label={ariaLabel}
        tabIndex={tabIndex}
        className="flex min-w-0 flex-col text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary enabled:cursor-pointer disabled:cursor-not-allowed"
      >
        {surface}
      </button>
      {overlays.map((overlay, index) => (
        <div key={index} className={cn('absolute', overlay.props.className ?? 'right-1 top-1')}>
          {overlay.props.children}
        </div>
      ))}
    </div>
  );
}

export const Tile = Object.assign(Root, { Media, Caption, Overlay });
