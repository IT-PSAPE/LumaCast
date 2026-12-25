import { useEffect, useRef } from 'react';
import { readNumber } from './number';

/** A number typed over the one in a slider. Enter or leaving it keeps it, Escape does not. */
export function NumberEntry({
  label,
  value,
  onEnter,
  onClose,
}: {
  label: string;
  value: string;
  onEnter: (value: number) => void;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const left = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <input
      ref={field}
      type="text"
      inputMode="decimal"
      aria-label={label}
      defaultValue={value}
      className="absolute inset-y-0 right-0 z-3 w-16 rounded-control bg-tertiary px-3 text-right text-label-sm tabular-nums text-primary ring-1 ring-focus-ring outline-none"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          left.current = true;
          onClose();
        }
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
      onBlur={(event) => {
        if (left.current) return;
        left.current = true;
        const typed = event.currentTarget.value === value ? null : readNumber(event.currentTarget.value);
        onClose();
        if (typed !== null) onEnter(typed);
      }}
    />
  );
}
