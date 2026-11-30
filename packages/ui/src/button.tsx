import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Button as BaseButton } from '@base-ui/react/button';
import { cn } from './cn';
import { cv } from './cv';
import { Spinner } from './spinner';

export type ButtonVariant = 'default' | 'success' | 'danger' | 'ghost' | 'primary' | 'tinted' | 'outline';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type ButtonShape = 'box' | 'pill';

// One variant matrix drives both `Button` and `Button.Icon`. The
// `kind` axis ('text' | 'icon') selects the geometry; variant colours, pressed
// state and fullWidth are shared.
//
// Icon position follows child order: an icon before the label leads, after it trails.
//
// Disabled styling keys off Base UI's `data-disabled` attribute (present
// whenever `disabled` is true). `loading` also sets `disabled` so it cannot be
// activated, and `data-loading` restores full opacity for that case.
//
// Heights (px). Text: xs 22, sm 24, md ~25 (legacy padding), lg 28, xl 34.
// Icon (square): xs 20, sm 24, md/lg 28, xl 32.
export const buttonVariants = cv({
  base: 'relative cursor-pointer outline-none transition-colors rounded-control focus-visible:ring-2 focus-visible:ring-focus-ring data-disabled:cursor-not-allowed data-disabled:pointer-events-none data-disabled:opacity-50 data-loading:data-disabled:opacity-100',
  variants: {
    kind: {
      text: 'inline-flex items-center justify-center gap-1.5 whitespace-nowrap',
      // An icon's size prop owns its square hit area. Constrained parents
      // must wrap or scroll their groups rather than squeeze the control.
      icon: 'shrink-0',
    },
    variant: {
      default: 'bg-tertiary text-primary hover:bg-brand-subtle data-popup-open:bg-surface-pressed',
      success: 'bg-success-soft text-primary hover:bg-success-soft-hover data-popup-open:bg-success-soft-hover data-popup-open:ring-1 data-popup-open:ring-inset data-popup-open:ring-success-border',
      danger: 'bg-error-soft text-primary hover:bg-error-soft-hover data-popup-open:bg-error-soft-hover data-popup-open:ring-1 data-popup-open:ring-inset data-popup-open:ring-error-border',
      ghost: 'bg-transparent text-secondary hover:bg-surface-hover hover:text-primary data-popup-open:bg-surface-pressed data-popup-open:text-primary',
      primary: 'bg-brand-solid text-on-solid hover:bg-brand-solid-hover active:bg-brand-solid-pressed data-popup-open:bg-brand-solid-pressed focus-visible:outline-solid focus-visible:outline-1 focus-visible:-outline-offset-(--stroke-hairline) focus-visible:outline-on-solid',
      tinted: 'bg-brand-soft text-primary hover:bg-brand-soft-hover data-popup-open:bg-brand-soft-hover data-popup-open:ring-1 data-popup-open:ring-inset data-popup-open:ring-brand',
      outline: 'bg-transparent text-primary ring-(length:--stroke-hairline) ring-inset ring-(--border-color-primary) hover:bg-surface-hover data-popup-open:bg-surface-pressed',
    },
    size: {
      xs: null,
      sm: null,
      md: null,
      lg: null,
      xl: null,
    },
    // Public corner shape (Badge vocabulary). `box` is the base radius.
    // Named `box` rather than `rounded` so the value can never be mistaken for
    // a utility class — the radius guard reads class strings, not prop types.
    shape: {
      box: null,
      pill: 'rounded-full',
    },
    // `on` is the visual pressed state.
    on: {
      true: null,
      false: null,
    },
    fullWidth: {
      true: 'flex w-full',
      false: null,
    },
  },
  defaultVariants: {
    kind: 'text',
    shape: 'box',
    variant: 'default',
    size: 'md',
    on: false,
    fullWidth: false,
  },
  compoundVariants: [
    // Text geometry.
    { kind: 'text', size: 'xs', className: 'h-button-xs px-2 label-xs' },
    { kind: 'text', size: 'sm', className: 'h-control-sm px-2.5 label-xs' },
    { kind: 'text', size: 'md', className: 'px-3 py-1.5 label-xs' },
    { kind: 'text', size: 'lg', className: 'h-control-md px-3.5 label-xs' },
    { kind: 'text', size: 'xl', className: 'h-button-xl px-4 label-sm' },
    // Icon geometry. md aliases lg since both are 28px.
    { kind: 'icon', size: 'xs', className: 'inline-flex size-button-icon-xs items-center justify-center *:size-icon-xs' },
    { kind: 'icon', size: 'sm', className: 'inline-flex size-control-sm items-center justify-center *:size-button-glyph-sm' },
    { kind: 'icon', size: 'md', className: 'inline-flex size-control-md items-center justify-center *:size-icon-sm' },
    { kind: 'icon', size: 'lg', className: 'inline-flex size-control-md items-center justify-center *:size-icon-sm' },
    { kind: 'icon', size: 'xl', className: 'inline-flex size-control-lg items-center justify-center *:size-button-glyph-xl' },
    // Resting text colour: icon ghost is tertiary, text ghost is secondary.
    { kind: 'text', variant: 'ghost', className: 'text-secondary' },
    { kind: 'icon', variant: 'ghost', className: 'text-tertiary' },
    // Pressed / active.
    { variant: 'default', on: true, className: 'bg-surface-pressed text-primary' },
    { variant: 'success', on: true, className: 'bg-success-soft-hover text-primary ring-1 ring-inset ring-success-border' },
    { variant: 'danger', on: true, className: 'bg-error-soft-hover text-primary ring-1 ring-inset ring-error-border' },
    { variant: 'ghost', on: true, className: 'bg-surface-pressed text-primary' },
    { variant: 'primary', on: true, className: 'bg-brand-solid-pressed' },
    { variant: 'tinted', on: true, className: 'bg-brand-soft-hover ring-1 ring-inset ring-brand' },
    { variant: 'outline', on: true, className: 'bg-surface-pressed' },
  ],
});

interface ButtonSharedProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'> {
  children: ReactNode;
  className?: string;
  /** Forwarded to the underlying `<button>` (React 19 ref prop). */
  ref?: Ref<HTMLButtonElement>;
  /** Corner shape. `pill` is fully round. Default `box`, the base radius. */
  shape?: ButtonShape;
  fullWidth?: boolean;
  /** Accessible name (`aria-label`), especially for icon-only buttons. */
  label?: string;
  /** Shows a spinner and blocks activation. The width of the button is preserved. */
  loading?: boolean;
  /** Toggle state. Sets `aria-pressed` and the pressed styling. */
  pressed?: boolean;
  /** Size scale. `md` (default) is the legacy metric. */
  size?: ButtonSize;
  variant?: ButtonVariant;
}

export type ButtonRootProps = ButtonSharedProps;
export type IconButtonProps = ButtonSharedProps;

function renderButton(
  kind: 'text' | 'icon',
  {
    children,
    className,
    disabled = false,
    fullWidth = false,
    label,
    loading = false,
    pressed,
    ref,
    shape = 'box',
    size = 'md',
    type = 'button',
    variant = 'default',
    ...buttonProps
  }: ButtonSharedProps,
) {
  const button = (
    <BaseButton
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      data-loading={loading ? '' : undefined}
      {...buttonProps}
      className={cn(
        buttonVariants({ kind, shape, variant, size, on: pressed === true, fullWidth }),
        loading && kind === 'icon' && '[&>:not([data-spinner])]:invisible',
        className,
      )}
    >
      {loading && kind === 'text' ? (
        <span className={'inline-flex items-center gap-1.5 opacity-0'}>
          {children}
        </span>
      ) : children}
      {loading ? (
        <span data-spinner="" aria-hidden="true" className="pointer-events-none absolute inset-0 m-auto grid place-items-center">
          <Spinner size="sm" />
        </span>
      ) : null}
    </BaseButton>
  );

  return button;
}

function Root(props: ButtonRootProps) {
  return renderButton('text', props);
}

function Icon(props: IconButtonProps) {
  return renderButton('icon', props);
}

export const Button = Object.assign(Root, {
  Icon,
});
