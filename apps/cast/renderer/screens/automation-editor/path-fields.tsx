import { useEffect, useRef, useState } from 'react';
import { isClockTime, type ClockTime, type TimeCondition } from '@lumacast/automation';
import { Input, Select } from '@lumacast/ui';

type PathKind = TimeCondition['kind'];

const KIND_LABELS: Record<PathKind, string> = { before: 'Before', after: 'After', between: 'Between', at: 'At' };

const timeOf = (when: TimeCondition): ClockTime => (when.kind === 'between' ? when.from : when.time);

function oneHourAfter(time: ClockTime): ClockTime {
  const [hours, minutes] = time.split(':').map(Number);
  return `${String((hours + 1) % 24).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Another kind of check on the same time. Between needs two, so its end is an hour after its start. */
export function withKind(when: TimeCondition, kind: PathKind): TimeCondition {
  if (kind === when.kind) return when;
  const time = timeOf(when);
  return kind === 'between' ? { kind, from: time, to: oneHourAfter(time) } : { kind, time };
}

export function WhenSelect({ when, onChange }: { when: TimeCondition; onChange: (when: TimeCondition) => void }) {
  return (
    <Select aria-label="When" value={when.kind} onValueChange={(kind) => onChange(withKind(when, kind))} className="w-auto max-w-full shrink-0">
      {(Object.keys(KIND_LABELS) as PathKind[]).map((kind) => <Select.Option key={kind} value={kind}>{KIND_LABELS[kind]}</Select.Option>)}
    </Select>
  );
}

interface TimeFieldProps {
  label: 'Time' | 'From' | 'To';
  value: ClockTime;
  onChange: (time: ClockTime) => void;
  focusOnMount?: boolean;
}

/** A time of day. Only a whole time is passed on, so a half-typed one never replaces the last good one. */
export function TimeField({ label, value, onChange, focusOnMount }: TimeFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusOnMount) input.current?.focus();
  }, [focusOnMount]);
  const [draft, setDraft] = useState(value);
  // Typing a time passes through values the browser reports as empty, so the field keeps its own text until a change comes from outside.
  const [known, setKnown] = useState(value);
  if (value !== known) {
    setKnown(value);
    setDraft(value);
  }

  return (
    <Input
      type="time"
      aria-label={label}
      ref={input}
      value={draft}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (isClockTime(next) && next !== value) {
          setKnown(next);
          onChange(next);
        }
      }}
      onBlur={() => { setDraft(known); }}
      className="min-w-24 flex-1 [&::-webkit-calendar-picker-indicator]:hidden"
    />
  );
}

/** What a path checks, on one row: the kind of check and its time, or its two times. */
export function PathFields({ when, onChange, autoFocus }: { when: TimeCondition; onChange: (when: TimeCondition) => void; autoFocus?: boolean }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <WhenSelect when={when} onChange={onChange} />
      {when.kind === 'between' ? (
        <>
          <TimeField label="From" value={when.from} onChange={(from) => onChange({ ...when, from })} focusOnMount={autoFocus} />
          <TimeField label="To" value={when.to} onChange={(to) => onChange({ ...when, to })} />
        </>
      ) : (
        <TimeField label="Time" value={when.time} onChange={(time) => onChange({ ...when, time })} focusOnMount={autoFocus} />
      )}
    </div>
  );
}
