import { Children, createContext, forwardRef, isValidElement, useContext, type ButtonHTMLAttributes, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Label as TextLabel } from './text';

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

export interface TileProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'onClick'> {
  /** When omitted, the button is an action and has no toggle state. */
  selected?: boolean;
  disabled?: boolean;
  orientation?: 'vertical' | 'horizontal';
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
  /** CSS aspect-ratio, e.g. `4 / 3`, or `auto` for the content's own ratio. Defaults to `16 / 9`. */
  aspect?: string;
  /** Set a width or a height, any CSS length; the other side follows from `aspect`. */
  width?: string;
  height?: string;
  className?: string;
  title?: string;
  children: ReactNode;
}
export interface TilePartProps {
  className?: string;
  children: ReactNode;
}

const tileStyles = cv({
  base: 'group/tile relative isolate flex min-w-0 overflow-hidden rounded-hairline bg-secondary transition-colors motion-reduce:transition-none after:pointer-events-none after:absolute after:inset-0 after:rounded-hairline after:content-[""]',
  variants: {
    orientation: { vertical: 'flex-col', horizontal: 'flex-row' },
    selected: {
      true: 'after:border-2 after:border-brand',
      false: 'after:border after:border-primary hover:after:border-strong',
    },
    disabled: { true: 'opacity-50', false: '' },
  },
  defaultVariants: { orientation: 'vertical', selected: false, disabled: false },
});

const OrientationContext = createContext<'vertical' | 'horizontal'>('vertical');
const SelectedContext = createContext(false);

const mediaStyles = cv({
  base: 'relative block overflow-hidden bg-tertiary',
  variants: {
    // `self-start` keeps a taller caption from stretching the media out of its ratio.
    orientation: { vertical: '', horizontal: 'shrink-0 self-start' },
    sized: { true: '', false: '' },
  },
  compoundVariants: [
    { orientation: 'vertical', sized: false, class: 'w-full' },
    { orientation: 'horizontal', sized: false, class: 'w-32' },
  ],
  defaultVariants: { orientation: 'vertical', sized: false },
});

function Media({ aspect = '16 / 9', width, height, className, title, children }: TileMediaProps) {
  const orientation = useContext(OrientationContext);
  const sized = width !== undefined || height !== undefined;
  return (
    <span title={title} className={cn(mediaStyles({ orientation, sized }), className)} style={{ aspectRatio: aspect, width, height }}>
      {children}
    </span>
  );
}

function Caption({ className, children }: TilePartProps) {
  const selected = useContext(SelectedContext);
  return (
    <div className={cn('flex min-w-0 flex-1 items-center px-2 py-1.5 text-left', className)}>
      {typeof children === 'string' || typeof children === 'number'
        ? <TextLabel.sm tone={selected ? 'primary' : 'secondary'} weight={selected ? 'strong' : 'regular'}>{children}</TextLabel.sm>
        : children}
    </div>
  );
}

function Overlay(_props: TilePartProps): ReactElement | null {
  // Slot marker: Root renders it outside the clickable surface.
  return null;
}

const Root = forwardRef<HTMLButtonElement, TileProps>(function Root({ selected, disabled = false, orientation = 'vertical', onClick, 'aria-label': ariaLabel, tabIndex, className, children, ...surfaceProps }, ref) {
  const isSelected = selected === true;
  const surface: ReactNode[] = [];
  const overlays: ReactElement<TilePartProps>[] = [];
  for (const child of Children.toArray(children)) {
    if (isValidElement<TilePartProps>(child) && child.type === Overlay) overlays.push(child);
    else surface.push(child);
  }
  return (
    <OrientationContext.Provider value={orientation}>
    <SelectedContext.Provider value={isSelected}>
    <div data-orientation={orientation} data-selected={isSelected ? '' : undefined} data-disabled={disabled ? '' : undefined} className={tileStyles({ orientation, selected: isSelected, disabled, className })}>
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        ref={ref}
        aria-pressed={selected === undefined ? undefined : selected}
        aria-label={ariaLabel}
        tabIndex={tabIndex}
        className={cn('relative z-0 flex min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring enabled:cursor-pointer disabled:cursor-not-allowed', orientation === 'vertical' ? 'flex-col' : 'flex-row')}
        {...surfaceProps}
      >
        {surface}
      </button>
      {overlays.map((overlay, index) => (
        <div key={index} className={cn('absolute', overlay.props.className ?? 'right-1 top-1')}>
          {overlay.props.children}
        </div>
      ))}
    </div>
    </SelectedContext.Provider>
    </OrientationContext.Provider>
  );
});

export const Tile = Object.assign(Root, { Media, Caption, Overlay });
