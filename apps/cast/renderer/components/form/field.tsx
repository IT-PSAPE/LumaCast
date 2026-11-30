import { Children, isValidElement, type HTMLAttributes, type KeyboardEventHandler, type ReactNode, type Ref } from 'react';
import { cn, NumberField, TextField, Field } from '@lumacast/ui';

function FieldIcon({ children, className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={className} {...rest}>
      {children}
    </span>
  );
}

interface FieldInputProps {
  children?: ReactNode;
  disabled?: boolean;
  type?: 'number' | 'text' | 'password';
  value: string | number;
  onChange: (value: string) => void;
  onBlur?: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  wide?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
  ariaLabel?: string;
}

// Adapter from the app's raw-string field contract (`value`/`onChange` carry the
// text as typed, a `FieldIcon` child supplies the leading glyph) onto the design
// system's TextField and raw-mode NumberField. Partial numeric text such as
// "-" or "12." reaches `onChange` verbatim; stepping keys clamp to min/max.
// `size="lg"` keeps the inspector density (32px box, 12px text) these forms had
// before the move to the shared fields.
function FieldInput({ children, disabled = false, type = 'text', value, onChange, onBlur, onKeyDown, placeholder, min, max, step, label, wide, inputRef, className, ariaLabel }: FieldInputProps) {
  const icon = extractFieldIcon(children);
  const rootClassName = cn(wide && 'col-span-full', className);
  const handleBlur = onBlur ? () => { onBlur(); } : undefined;

  if (type === 'number') {
    const control = (
      <NumberField
        raw
        value={String(value)}
        onChange={onChange}
        min={min}
        max={max}
        step={step}
        size="lg"
        aria-label={ariaLabel}
        placeholder={placeholder}
        disabled={disabled}
        onBlur={handleBlur}
        onKeyDown={onKeyDown}
        ref={inputRef}
        className={label ? 'w-full' : rootClassName}
      >{icon ? <span className="order-first flex shrink-0 items-center text-tertiary">{icon}</span> : null}</NumberField>
    );
    return label ? <Field className={rootClassName}><Field.Label>{label}</Field.Label>{control}</Field> : control;
  }

  const control = (
    <TextField
      value={String(value)}
      onValueChange={onChange}
      type={type}
      size="lg"
      aria-label={ariaLabel}
      placeholder={placeholder}
      disabled={disabled}
      onBlur={handleBlur}
      onKeyDown={onKeyDown}
      ref={inputRef}
      className={label ? 'w-full' : rootClassName}
    >{icon ? <span className="order-first flex shrink-0 items-center text-tertiary">{icon}</span> : null}</TextField>
  );
  return label ? <Field className={rootClassName}><Field.Label>{label}</Field.Label>{control}</Field> : control;
}

function extractFieldIcon(children: ReactNode): ReactNode {
  let icon: ReactNode = null;

  Children.forEach(children, (child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return;
    if (child.type !== FieldIcon) return;
    icon = child.props.children;
  });

  return icon;
}

export { FieldIcon, FieldInput };
