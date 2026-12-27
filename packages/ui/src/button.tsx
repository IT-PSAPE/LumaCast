import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { Button as BaseButton } from '@base-ui/react/button';
import { cn } from './cn';
import { cv } from './cv';
import { Spinner } from './spinner';

export type ButtonVariant = 'default' | 'primary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

// Panel actions can set a default through menu and tooltip triggers. Explicit sizes still win.
export const IconButtonSizeContext = createContext<ButtonSize | undefined>(undefined);

// One variant matrix drives both `Button` and `Button.Icon`. The
// `kind` axis ('text' | 'icon') selects the geometry; variant colours, pressed
// state and fullWidth are shared.
//
// Variants: `primary` for the main action of an area (one per area), `default`
// for other actions, `outline` for those on a raised surface, where the
// `default` fill disappears, `ghost` for quiet ones, `danger` for stop and delete.
//
// Icon position follows child order: an icon before the label leads, after it trails.
//
// Disabled styling keys off Base UI's `data-disabled` attribute (present
// whenever `disabled` is true). `loading` also sets `disabled` so it cannot be
// activated, and `data-loading` restores full opacity for that case.
//
// Heights (px). Text: sm 22, md 24, lg 28.
// Icon (square): sm 20, md 24, lg 28.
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
      danger: 'bg-error-soft text-primary hover:bg-error-soft-hover data-popup-open:bg-error-soft-hover data-popup-open:ring-1 data-popup-open:ring-inset data-popup-open:ring-error-border',
      ghost: 'bg-transparent text-secondary hover:bg-surface-hover hover:text-primary data-popup-open:bg-surface-pressed data-popup-open:text-primary',
      outline: 'border border-strong bg-transparent text-primary hover:bg-brand-subtle data-popup-open:bg-surface-pressed',
      primary: 'bg-brand-solid text-on-solid hover:bg-brand-solid-hover active:bg-brand-solid-pressed data-popup-open:bg-brand-solid-pressed focus-visible:outline-solid focus-visible:outline-1 focus-visible:-outline-offset-(--stroke-hairline) focus-visible:outline-on-solid',
    },
    size: {
      sm: null,
      md: null,
      lg: null,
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
    variant: 'default',
    size: 'lg',
    on: false,
    fullWidth: false,
  },
  compoundVariants: [
    // Text geometry.
    { kind: 'text', size: 'sm', className: 'h-button-sm px-2 text-label-sm' },
    { kind: 'text', size: 'md', className: 'h-control-sm px-2.5 text-label-sm' },
    { kind: 'text', size: 'lg', className: 'h-control-md px-3 text-label-sm' },
    // Icon geometry.
    { kind: 'icon', size: 'sm', className: 'inline-flex size-button-icon-sm items-center justify-center *:size-icon-sm' },
    { kind: 'icon', size: 'md', className: 'inline-flex size-control-sm items-center justify-center *:size-button-glyph' },
    { kind: 'icon', size: 'lg', className: 'inline-flex size-control-md items-center justify-center *:size-icon-md' },
    // Resting text colour: icon ghost is tertiary, text ghost is secondary.
    { kind: 'text', variant: 'ghost', className: 'text-secondary' },
    { kind: 'icon', variant: 'ghost', className: 'text-tertiary' },
    // Pressed / active. A default or outline toggle that is on takes the brand tint, so it reads as on at a glance.
    { variant: 'default', on: true, className: 'bg-brand-soft text-brand hover:bg-brand-soft-hover' },
    { variant: 'outline', on: true, className: 'border-brand bg-brand-soft text-brand hover:bg-brand-soft-hover' },
    { variant: 'danger', on: true, className: 'bg-error-soft-hover text-primary ring-1 ring-inset ring-error-border' },
    { variant: 'ghost', on: true, className: 'bg-surface-pressed text-primary' },
    { variant: 'primary', on: true, className: 'bg-brand-solid-pressed' },
  ],
});

interface ButtonSharedProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'> {
  children: ReactNode;
  className?: string;
  /** Forwarded to the underlying `<button>` (React 19 ref prop). */
  ref?: Ref<HTMLButtonElement>;
  fullWidth?: boolean;
  /** Accessible name (`aria-label`), especially for icon-only buttons. */
  label?: string;
  /** Shows a spinner and blocks activation. The width of the button is preserved. */
  loading?: boolean;
  /** Toggle state. Sets `aria-pressed` and the pressed styling. */
  pressed?: boolean;
  /** Default `lg`. Icon buttons inherit the panel action size when present. */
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
    size = 'lg',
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
        buttonVariants({ kind, variant, size, on: pressed === true, fullWidth }),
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
          <Spinner size="md" />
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
  const inheritedSize = useContext(IconButtonSizeContext);
  return renderButton('icon', { ...props, size: props.size ?? inheritedSize });
}

export const Button = Object.assign(Root, {
  Icon,
});
