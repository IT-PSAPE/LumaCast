import { useState, type KeyboardEvent } from 'react';

interface SplitInputProps {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  label: string;
  className?: string;
}

// A bare numeric channel input for the picker's segmented groups. It is a plain
// spinbutton: valid typed numbers are reported (clamped) as they are typed, the
// field shows the in-progress text while focused, and arrows step by 1 (10 with
// Shift).
export function SplitInput({ value, onChange, min, max, label, className = 'min-w-0 flex-1 px-1' }: SplitInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));

  function handleChange(text: string) {
    setDraft(text);
    const parsed = Number(text);
    if (text.trim() !== '' && Number.isFinite(parsed)) onChange(clamp(parsed));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.currentTarget.blur();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const step = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
      setDraft(null);
      onChange(clamp(value + step));
    }
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      role="spinbutton"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      value={draft ?? String(value)}
      onChange={(event) => handleChange(event.target.value)}
      onBlur={() => setDraft(null)}
      onKeyDown={handleKeyDown}
      className={`w-full bg-transparent py-1 text-center text-sm text-primary outline-none ${className}`}
    />
  );
}
