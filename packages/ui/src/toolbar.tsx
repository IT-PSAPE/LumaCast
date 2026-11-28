import { createContext, useContext, type HTMLAttributes, type ReactNode } from 'react';
import { Toolbar as BaseToolbar } from '@base-ui/react/toolbar';
import { cn } from './cn';
import { cv } from './cv';
import { Button, type ButtonRootProps } from './button';

// One height scale for action rows. The apps used 36/40/48/64 with no reason:
//   sm = 36px (h-9)  flux viewer toolbar (36) and flux header (40, rounded down)
//   md = 48px (h-12) chord bar (48) and cast/soundboard action rows
//   lg = 64px (h-16) stream's tall control strip (64)
// The `floating` variant is content-sized and ignores `size`.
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
    size: { sm: 'h-9', md: 'h-12', lg: 'h-16' },
    variant: {
      plain: 'shrink-0 px-3',
      bordered: 'shrink-0 border-b border-primary bg-secondary px-3',
      surface: 'shrink-0 bg-secondary px-3',
      floating: 'w-fit gap-0.5 rounded-surface border border-primary bg-surface-floating p-1 shadow-popover backdrop-blur-sm',
    },
    distribution: {
      packed: null,
      equal: 'w-full [&>button]:min-w-0 [&>button]:flex-1',
    },
  },
  compoundVariants: [{ variant: 'floating', class: 'h-auto' }],
  defaultVariants: { size: 'md', variant: 'plain', distribution: 'packed' },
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
  variant?: 'plain' | 'surface' | 'bordered' | 'floating';
  /** Accessible name of the toolbar. */
  label?: string;
  /** Opt into equal width for direct toolbar buttons. */
  distribution?: 'packed' | 'equal';
  /** Accents enabled icon buttons without changing their background. */
  iconTone?: 'default' | 'brand';
}

const ToolbarIconTone = createContext<NonNullable<ToolbarProps['iconTone']>>('default');

function Root({
  children, size = 'md', variant = 'plain', distribution = 'packed', iconTone = 'default', label, className, ...rest
}: ToolbarProps) {
  return (
    <ToolbarIconTone.Provider value={iconTone}>
      <BaseToolbar.Root aria-label={label} data-variant={variant} {...rest} className={cn(rootStyles({ size, variant, distribution }), className)}>
        {children}
      </BaseToolbar.Root>
    </ToolbarIconTone.Provider>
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
function Action({ icon = false, ref, children, disabled = false, loading = false, className, ...buttonProps }: ToolbarButtonProps) {
  const unavailable = disabled || loading;
  const iconTone = useContext(ToolbarIconTone);
  const iconClassName = cn(
    'group-data-[variant=floating]:size-(--size-toolbar-floating-icon)',
    iconTone === 'brand' && !unavailable && '[&>svg]:text-brand',
    className,
  );
  const button = icon
    ? <Button.Icon {...buttonProps} className={iconClassName} disabled={disabled} loading={loading}>{children}</Button.Icon>
    : <Button {...buttonProps} className={className} disabled={disabled} loading={loading}>{children}</Button>;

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
  return <BaseToolbar.Separator className={cn('h-5 w-px shrink-0 border-l border-primary', className)} />;
}

function Spacer({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('flex-1', className)} />;
}

export const Toolbar = Object.assign(Root, { Start, Center, End, Group, Button: Action, Separator, Spacer });
