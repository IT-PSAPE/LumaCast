import { useId, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { useFieldContext } from './field';
import { Popover } from './popover';
import { TextField } from './text-field';
import { ColorPickerPanel } from './color-picker-panel';
import { normalizeHex } from './color-hex';

export { normalizeHex };

export interface ColorFieldProps {
  /** Hex, with or without alpha: `#RRGGBB` or `#RRGGBBAA`. */
  value: string;
  onValueChange: (value: string) => void;
  /** Preserve/accept the `AA` suffix. Default true. */
  allowAlpha?: boolean;
  /** Show the hex text input beside the swatch. Default true. */
  showInput?: boolean;
  /**
   * Popover opened from the swatch. Omitted: the built-in picker (saturation/brightness area,
   * hue and alpha sliders, hex entry, and an eyedropper where the platform has one).
   * A node replaces it; `false` makes the swatch a plain, non-interactive preview.
   */
  picker?: ReactNode | false;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  id?: string;
  className?: string;
}

// Checkerboard from two gradients, coloured by border tokens so it follows the theme.
const CHECKER: CSSProperties = {
  backgroundImage:
    'conic-gradient(var(--border-color-primary) 25%, var(--border-color-secondary) 0 50%, var(--border-color-primary) 0 75%, var(--border-color-secondary) 0)',
  backgroundSize: '8px 8px',
};

export function ColorField({
  value,
  onValueChange,
  allowAlpha = true,
  showInput = true,
  picker,
  size = 'md',
  disabled,
  id,
  className,
}: ColorFieldProps): ReactElement {
  const field = useFieldContext();
  const generatedId = useId();
  const controlId = field?.id ?? id ?? generatedId;
  const valueId = `${controlId}-value`;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const isDisabled = disabled ?? field?.disabled ?? false;
  if (isDisabled && open) setOpen(false);
  // Bumped when an invalid draft is committed so TextField remounts and shows the last valid value.
  const [revision, setRevision] = useState(0);

  // Canonical incoming value; an unparseable one falls back to black. When alpha
  // is disallowed the suffix is dropped for display and emission.
  const parsed = normalizeHex(value, true) ?? '#000000';
  const current = allowAlpha ? parsed : parsed.slice(0, 7);
  const rgb = current.slice(0, 7);
  const alphaSuffix = current.length === 9 ? current.slice(7) : '';
  const alpha = alphaSuffix ? parseInt(alphaSuffix, 16) / 255 : 1;

  function commit(draft: string) {
    const next = normalizeHex(draft, allowAlpha);
    if (!next) {
      setRevision((n) => n + 1);
      return;
    }
    // Typed RGB only: keep the existing alpha. A typed 8-digit value wins.
    const merged = next.length === 7 ? next + alphaSuffix : next;
    if (merged !== current) onValueChange(merged);
    else setRevision((n) => n + 1);
  }

  const swatchSize = size === 'sm' ? 'size-4' : size === 'md' ? 'size-5' : 'size-6';
  const targetSize = size === 'sm' ? 'size-control-sm' : size === 'md' ? 'size-control-md' : 'size-control-lg';
  const swatchBase = cn('relative block shrink-0 overflow-hidden rounded-hairline border border-primary', swatchSize);
  const fill = (
    <span aria-hidden="true" className="absolute inset-0" style={{ backgroundColor: rgb + (alphaSuffix || '') }} />
  );
  const name = `Colour ${current}`;

  const pickerContent = picker === false ? null : picker ?? (
    <ColorPickerPanel value={current} onValueChange={onValueChange} allowAlpha={allowAlpha} label="Colour" />
  );

  const swatch = pickerContent ? (
    <button
      type="button"
      id={showInput ? undefined : controlId}
      ref={setAnchor}
      aria-label={field ? undefined : name}
      aria-labelledby={field?.labelledBy ? `${field.labelledBy} ${valueId}` : undefined}
      aria-describedby={field?.describedBy}
      aria-haspopup="dialog"
      aria-expanded={open && !isDisabled}
      disabled={isDisabled}
      onClick={() => setOpen((o) => !o)}
      className={cn('grid shrink-0 cursor-pointer place-items-center rounded-control focus-visible:ring-1 focus-visible:ring-focus-ring focus-visible:outline-none disabled:cursor-not-allowed', targetSize)}
    >
      <span className={swatchBase} style={alpha < 1 ? CHECKER : undefined}>{fill}</span>
      <span id={valueId} className="sr-only">{current}</span>
    </button>
  ) : (
    <span role="img" aria-label={field ? undefined : name} aria-labelledby={field?.labelledBy ? `${field.labelledBy} ${valueId}` : undefined} className={swatchBase} style={alpha < 1 ? CHECKER : undefined}>
      {fill}
      <span id={valueId} className="sr-only">{current}</span>
    </span>
  );

  const popover = pickerContent ? (
    <Popover.Root anchor={anchor} open={open && !isDisabled} onOpenChange={setOpen}>
      <Popover.Content placement="bottom-start" className="min-w-0 max-w-[var(--available-width,100vw)] rounded-container border border-primary bg-secondary p-2 shadow-lg">
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- listens for Escape bubbling from the picker content; not itself a control */}
      <div
        onKeyDown={(event) => {
          // Escape closes the picker and returns focus to the swatch that opened it.
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          setOpen(false);
          anchor?.focus();
        }}
      >
        {pickerContent}
      </div>
      </Popover.Content>
    </Popover.Root>
  ) : null;

  if (showInput) {
    return (
      <>
        <TextField
          key={revision}
          value={current}
          onValueChange={commit}
          commitOn="blur"
          size={size}
          disabled={disabled}
          selectOnFocus
          maxLength={allowAlpha ? 9 : 7}
          id={controlId}
          className={cn('[&_input]:uppercase', className)}
        >{/* The swatch sits against the field's edge, so it lines up with the fields above and below it. */}
          <span className={cn('order-first -mr-1.5 inline-flex shrink-0 items-center', size === 'md' ? '-ml-3' : '-ml-2')}>{swatch}</span></TextField>
        {popover}
      </>
    );
  }

  const swatchControl = (
    <div className={cn('inline-flex', isDisabled && 'opacity-50', className)} aria-describedby={field?.describedBy}>
      {swatch}
    </div>
  );
  return <>{swatchControl}{popover}</>;
}
