import { createContext, useContext, type HTMLAttributes, type ReactNode } from 'react';
import { Toolbar as BaseToolbar } from '@base-ui/react/toolbar';
import { cn } from './cn';
import { cv } from './cv';
import { Button, type ButtonRootProps, type ButtonSize } from './button';

// One height scale for action rows. The apps used 36/40/48/64 with no reason:
//   sm = 36px (h-9)  flux viewer toolbar (36) and flux header (40, rounded down)
//   md = 48px (h-12) chord bar (48) and cast/soundboard action rows
//   lg = 64px (h-16) stream's tall control strip (64)
// The `floating` and `segmented` variants are content-sized and ignore `size`.
// Heights come from the toolbar size tokens (--spacing-toolbar-*).
//
// Built on Base UI's Toolbar. Only Toolbar.Button items join its roving-focus
// sequence; ordinary Button descendants remain independent tab stops. The
// `floating` treatment replaces the retired button-group surface.
//
// Deferred: `Overflow`. The apps solve overflow in different ways and it does
// not yet generalise.

const rootStyles = cv({
  base: 'group flex items-center gap-2',
  variants: {
    size: { sm: 'h-toolbar-sm', md: 'h-toolbar-md', lg: 'h-toolbar-lg' },
    // `padded` insets the row by the container padding; `flush` runs the
    // content to the edges (for rows inside a Panel that supplies its own inset).
    inset: { padded: '', flush: '' },
    variant: {
      plain: 'shrink-0',
      bordered: 'shrink-0 border-b border-primary bg-secondary',
      surface: 'shrink-0 bg-secondary',
      // One-shot actions among form fields: the SegmentedControl surface, as tall as a field and as wide as its place in
      // the row.
      segmented: 'h-auto min-w-0 flex-1 gap-0.5 rounded-container bg-surface-hover p-0.5 [&>button]:min-w-0 [&>button]:flex-1',
      floating: 'w-fit gap-0.5 rounded-surface border border-primary bg-surface-floating p-1 shadow-popover backdrop-blur-sm',
    },
    distribution: {
      packed: null,
      equal: 'w-full [&>button]:min-w-0 [&>button]:flex-1',
    },
  },
  compoundVariants: [
    { variant: 'floating', class: 'h-auto' },
    { variant: ['plain', 'bordered', 'surface'], inset: 'padded', class: 'px-3' },
    // Flush and equal together: every button is a cell of the bar, edge to edge and the bar's full height.
    { inset: 'flush', distribution: 'equal', class: 'gap-0 [&>button]:h-full [&>button]:rounded-none' },
  ],
  defaultVariants: { size: 'md', variant: 'plain', inset: 'padded', distribution: 'packed' },
});

const segmentStyles = cv({
  base: 'flex min-w-0 items-center gap-2',
  variants: {
    // Start and End share free space equally so Center is truly centred.
    place: { start: 'flex-1 justify-start', center: 'justify-center', end: 'flex-1 justify-end' },
  },
});

export interface ToolbarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** `plain` is transparent (inherits its container); `surface` paints bg-secondary; `bordered` adds a bottom rule on bg-secondary. */
  variant?: 'plain' | 'surface' | 'bordered' | 'floating' | 'segmented';
  /** Accessible name of the toolbar. */
  label?: string;
  /** `flush` removes the inline padding. Ignored by `floating`, which always pads. Default `padded`. */
  inset?: 'padded' | 'flush';
  /** `equal` shares the row's width evenly among its direct buttons. Default `packed`. */
  distribution?: 'packed' | 'equal';
  /** `brand` accents enabled icon button glyphs. Default `default`. */
  iconTone?: 'default' | 'brand';
}

// Toolbar.Button follows the toolbar's size: md in a small row, lg in the taller ones (Figma Toolbar card).
interface ToolbarStyleValue {
  size: 'sm' | 'md' | 'lg';
  variant: NonNullable<ToolbarProps['variant']>;
  iconTone: NonNullable<ToolbarProps['iconTone']>;
  cells: boolean;
}
const ToolbarContext = createContext<ToolbarStyleValue | null>(null);
const DEFAULT_TOOLBAR: ToolbarStyleValue = { size: 'md', variant: 'plain', iconTone: 'default', cells: false };

const contentSized = (variant: ToolbarStyleValue['variant']) => variant === 'floating' || variant === 'segmented';

/** Size of the surrounding toolbar row, or null outside one and in the content-sized variants. */
export function useToolbarSize() {
  const toolbar = useContext(ToolbarContext);
  return toolbar && !contentSized(toolbar.variant) ? toolbar.size : null;
}

const BUTTON_SIZE: Record<'sm' | 'md' | 'lg', ButtonSize> = { sm: 'md', md: 'lg', lg: 'lg' };

function Root({
  children, size = 'md', variant = 'plain', inset = 'padded', distribution = 'packed', iconTone = 'default', label, className, ...rest
}: ToolbarProps) {
  return (
    <ToolbarContext.Provider value={{ size, variant, iconTone, cells: inset === 'flush' && distribution === 'equal' }}>
      <BaseToolbar.Root aria-label={label} data-variant={variant} {...rest} className={cn(rootStyles({ size, variant, inset, distribution }), className)}>
        {children}
      </BaseToolbar.Root>
    </ToolbarContext.Provider>
  );
}

interface SegmentProps extends HTMLAttributes<HTMLDivElement> {
  children?: ReactNode;
}

export interface ToolbarButtonProps extends ButtonRootProps {
  /** Render the shared square icon-button variant. */
  icon?: boolean;
}

/**
 * Shared Button composed into Base UI's roving toolbar sequence. Unavailable
 * actions use the native disabled-button behavior and are skipped by roving
 * focus, matching the actual rendered element.
 */
function Action({ icon = false, ref, children, disabled = false, loading = false, size, className, ...buttonProps }: ToolbarButtonProps) {
  const toolbar = useContext(ToolbarContext) ?? DEFAULT_TOOLBAR;
  const unavailable = disabled || loading;
  const resolvedSize = size ?? (toolbar.variant === 'segmented' ? 'md' : toolbar.variant === 'floating' ? 'lg' : BUTTON_SIZE[toolbar.size]);
  const iconClassName = cn(toolbar.iconTone === 'brand' && !unavailable && '[&>svg]:text-brand', className);
  const button = icon
    ? <Button.Icon {...buttonProps} className={iconClassName} size={resolvedSize} disabled={disabled} loading={loading}>{children}</Button.Icon>
    : <Button {...buttonProps} className={className} size={resolvedSize} disabled={disabled} loading={loading}>{children}</Button>;

  return (
    <BaseToolbar.Button
      ref={ref}
      render={button}
      disabled={unavailable}
      focusableWhenDisabled={false}
    />
  );
}

function Start({ className, ...rest }: SegmentProps) {
  return <div {...rest} className={cn(segmentStyles({ place: 'start' }), className)} />;
}

function Center({ className, ...rest }: SegmentProps) {
  return <div {...rest} className={cn(segmentStyles({ place: 'center' }), className)} />;
}

function End({ className, ...rest }: SegmentProps) {
  return <div {...rest} className={cn(segmentStyles({ place: 'end' }), className)} />;
}

// A group draws its own leading rule when it directly follows another group,
// so callers never place separators between groups by hand.
const adjacentGroupRule = '[[data-toolbar-group]+&]:ml-1 [[data-toolbar-group]+&]:border-l [[data-toolbar-group]+&]:border-primary [[data-toolbar-group]+&]:pl-3';

export interface ToolbarGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children: ReactNode;
  /** Accessible name for the group. */
  label?: string;
}

function Group({ children, label, className, ...rest }: ToolbarGroupProps) {
  return (
    <BaseToolbar.Group aria-label={label} data-toolbar-group="" {...rest} className={cn('flex items-center gap-1', adjacentGroupRule, className)}>
      {children}
    </BaseToolbar.Group>
  );
}

function Separator({ className }: { className?: string }) {
  const { cells } = useContext(ToolbarContext) ?? DEFAULT_TOOLBAR;
  return <BaseToolbar.Separator className={cn('w-px shrink-0 border-l border-primary', cells ? 'h-full' : 'h-icon-lg', className)} />;
}

function Spacer({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('flex-1', className)} />;
}

export const Toolbar = Object.assign(Root, { Start, Center, End, Group, Button: Action, Separator, Spacer });
