import { Slider } from '@lumacast/ui';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { NumberEntry } from './NumberEntry';

interface Props {
  label: string;
  min: number;
  max: number;
  step: number;
  /** Null when the selected photos differ. */
  value: number | null;
  /** For photos that differ: where the slider stands, and how far they have been shifted in this drag. */
  mixed?: { at: number; by: number | null };
  /** Where a double click takes it back to. */
  start?: number;
  disabled?: boolean;
  /** Another photo or mask is another gesture. */
  subject: string;
  format?: (value: number) => string;
  /** The slider's value for a number typed as `format` writes it. */
  parse?: (typed: number) => number;
  onDraft: (value: number) => void;
  onCommit: (value: number) => void;
  onCancel: () => void;
  /** Gives every photo this value, also when they differ. */
  onSet?: (value: number) => void;
}

const signed = (value: number, step: number) =>
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(step < 1 ? (step < 0.1 ? 2 : 1) : 0)}`;

/** One setting of a photo: drag anywhere on it, press its number to type one, double-click to take it back. */
export function ControlSlider({
  label,
  min,
  max,
  step,
  value,
  mixed,
  start = 0,
  disabled,
  subject,
  format,
  parse = (typed) => typed,
  onDraft,
  onCommit,
  onCancel,
  onSet = onCommit,
}: Props) {
  const shift = mixed?.by ?? null;
  const shown = shift === null ? (value ?? mixed?.at ?? start) : mixed!.at + shift;
  const plain = (number: number) => (format ? format(number) : min < 0 ? signed(number, step) : String(number));
  const words = shift !== null ? (format ?? ((number: number) => signed(number, step)))(shift) : value === null ? 'Mixed' : plain(value);
  const [typing, setTyping] = useState(false);
  // Escape takes a drag back. To the slider it looks like another subject, which ends the gesture.
  const held = useRef<{ x: number; number: boolean } | null>(null);
  const [taken, setTaken] = useState(0);
  function key(event: KeyboardEvent) {
    if (typing) return;
    if (event.key === 'Escape' && held.current) {
      event.stopPropagation();
      held.current = null;
      setTaken(taken + 1);
    }
    if (event.key === 'Enter' && !disabled) {
      event.preventDefault();
      event.stopPropagation();
      setTyping(true);
    }
  }
  function letGo(event: PointerEvent) {
    const press = held.current;
    held.current = null;
    if (typing) return;
    // The arrow keys go back to the photos once the pointer lets go.
    if (event.currentTarget.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (press?.number && Math.abs(event.clientX - press.x) < 3 && !disabled) setTyping(true);
  }
  const set = (next: number) => {
    if (next !== value) onSet(next);
  };
  return (
    <div
      role="presentation"
      className="relative"
      onPointerDown={(event) => {
        held.current = { x: event.clientX, number: event.target instanceof Element && event.target.closest('output') !== null };
      }}
      onPointerUp={letGo}
      onKeyDown={key}
      onDoubleClick={() => {
        setTyping(false);
        if (!disabled) set(start);
      }}
    >
      <Slider
        relative
        label={label}
        min={min}
        max={max}
        step={step}
        fillFrom={min < 0 ? Math.min(max, 0) : min}
        value={shown}
        valueText={words}
        disabled={disabled}
        interactionKey={`${subject}/${taken}`}
        onValueChange={onDraft}
        onCommit={onCommit}
        onCancel={onCancel}
      >
        <Slider.Value className={value === start ? 'text-tertiary' : undefined}>{words}</Slider.Value>
      </Slider>
      {typing ? (
        <NumberEntry
          label={label}
          value={value === null ? '' : words}
          onClose={() => setTyping(false)}
          onEnter={(typed) => {
            const next = Math.round(parse(typed) / step) * step;
            set(Math.max(min, Math.min(max, Number(next.toFixed(4)))));
          }}
        />
      ) : null}
    </div>
  );
}
