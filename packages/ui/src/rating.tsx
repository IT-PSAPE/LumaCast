import { useRef, type KeyboardEvent } from 'react';
import { cn } from './cn';
import { useControllableValue } from './use-controllable-value';

// A star rating exposed as a radiogroup: one tab stop (roving tabindex), arrow
// keys move AND select, Home/End jump to the ends. `0` means unrated; with
// `allowClear` (default) pressing the current star again, or Delete/Backspace,
// clears it. Stars up to the value render filled.

export interface RatingProps {
  /** Controlled rating, `0` (none) to `max`. Omit for uncontrolled. */
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number) => void;
  /** Number of stars. Defaults to 5. */
  max?: number;
  /** Accessible name of the group (e.g. "Photo rating"). */
  label: string;
  disabled?: boolean;
  readOnly?: boolean;
  /** Clicking the current star (or Delete/Backspace) sets 0. Defaults to true. */
  allowClear?: boolean;
  size?: 'sm' | 'md';
  /** Set false to keep every star out of the tab sequence (pointer and shortcut use only). Defaults to true. */
  tabbable?: boolean;
  className?: string;
}

function Star({ filled, size }: { filled: boolean; size: 'sm' | 'md' }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      strokeWidth="2"
      strokeLinejoin="round"
      stroke="currentColor"
      fill={filled ? 'currentColor' : 'none'}
      className={size === 'sm' ? 'size-3.5' : 'size-4'}
    >
      <path d="m12 2.5 2.9 6.2 6.6.8-4.9 4.6 1.3 6.7L12 17.5l-5.9 3.3 1.3-6.7L2.5 9.5l6.6-.8Z" />
    </svg>
  );
}

export function Rating({
  value,
  defaultValue = 0,
  onValueChange,
  max = 5,
  label,
  disabled = false,
  readOnly = false,
  allowClear = true,
  size = 'md',
  tabbable = true,
  className,
}: RatingProps) {
  const [current, setCurrent] = useControllableValue(value, defaultValue, onValueChange);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const inactive = disabled || readOnly;
  // Exactly one star is tabbable: the selected one, else the first.
  const tabStop = current > 0 ? current : 1;

  function select(next: number, focus: boolean) {
    if (inactive) return;
    setCurrent(next);
    if (focus && next > 0) refs.current[next - 1]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, star: number) {
    let next: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = Math.min(max, star + 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = Math.max(1, star - 1);
    else if (event.key === 'Home') next = 1;
    else if (event.key === 'End') next = max;
    else if ((event.key === 'Delete' || event.key === 'Backspace') && allowClear) next = 0;
    if (next === null) return;
    event.preventDefault();
    select(next, true);
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-readonly={readOnly || undefined}
      className={cn('inline-flex items-center', className)}
    >
      {Array.from({ length: max }, (_, index) => {
        const star = index + 1;
        const checked = star === current;
        return (
          <button
            key={star}
            ref={(el) => { refs.current[index] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
            tabIndex={tabbable && star === tabStop ? 0 : -1}
            disabled={disabled}
            onClick={() => { select(checked && allowClear ? 0 : star, false); }}
            onKeyDown={(event) => { onKeyDown(event, star); }}
            className={cn(
              'inline-flex items-center justify-center rounded-control p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50',
              star <= current ? 'text-warning' : 'text-tertiary',
              inactive ? 'cursor-default' : 'cursor-pointer hover:text-warning',
            )}
          >
            <Star filled={star <= current} size={size} />
          </button>
        );
      })}
    </div>
  );
}
