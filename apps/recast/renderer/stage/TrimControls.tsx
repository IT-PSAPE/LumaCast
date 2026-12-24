import { useState } from 'react';
import { Pause, Play } from '@phosphor-icons/react';
import { Button, Input } from '@lumacast/ui';
import { formatTime, keptDuration, parseTime } from '@lumacast/media-model';
import { useClock, type Clock } from './hooks';
import { isTrimValid, type TrimEdge } from './trim';
import type { Span } from './view';

export interface TrimControlsProps {
  clock: Clock;
  trim: Span;
  duration: number;
  speed: number;
  tenths: boolean;
  playing: boolean;
  playable: boolean;
  locked: boolean;
  onToggle(): void;
  onEdge(edge: TrimEdge, time: number): void;
  /** A time field was entered, so its end should be in view. */
  onReveal(edge: TrimEdge): void;
}

export function TrimControls({ clock, trim, duration, speed, tenths, playing, playable, locked, onToggle, onEdge, onReveal }: TrimControlsProps) {
  const valid = isTrimValid(trim);
  const time = useClock(clock, (now) => formatTime(now, { tenths }));
  const field = (edge: TrimEdge) => <TimeField label={edge === 'start' ? 'Start time' : 'End time'} value={formatTime(trim[edge], { tenths })}
    disabled={locked} invalid={!valid && edge === 'end'} onEnter={() => onReveal(edge)} onTime={(next) => onEdge(edge, Math.min(next, duration))} />;

  return <div className="flex h-8 shrink-0 items-center gap-3">
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Button.Icon label={playing ? 'Pause' : 'Play'} disabled={locked || !playable || !valid} onClick={onToggle}>
        {playing ? <Pause weight="regular" /> : <Play weight="regular" />}
      </Button.Icon>
      <span className={`text-label-md tabular-nums text-primary ${locked ? 'opacity-50' : ''}`}>{time}</span>
    </div>
    <div className="flex shrink-0 items-center gap-2">
      <Button disabled={locked} onClick={() => onEdge('start', clock.time)}>Set Start</Button>
      {field('start')}
      <span className="text-body-md text-tertiary">to</span>
      {field('end')}
      <Button disabled={locked} onClick={() => onEdge('end', clock.time)}>Set End</Button>
    </div>
    <div role="status" className={`min-w-0 flex-1 truncate text-right text-body-md tabular-nums ${valid ? 'text-tertiary' : 'text-error'}`}>
      {valid ? `${formatTime(keptDuration(trim, duration, speed), { tenths })} kept` : 'Set the end after the start'}
    </div>
  </div>;
}

function TimeField({ label, value, disabled, invalid, onEnter, onTime }: {
  label: string; value: string; disabled: boolean; invalid: boolean; onEnter(): void; onTime(time: number): void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const accept = () => {
    if (typed === null) return;
    const time = parseTime(typed);
    setTyped(null);
    // An untouched field is rounded for reading, so writing it back would move the end by a hair.
    if (time !== null && typed.trim() !== value) onTime(time);
  };
  return <Input size="lg" className="w-24 tabular-nums" aria-label={label} spellCheck={false} autoComplete="off" value={typed ?? value} disabled={disabled} invalid={invalid}
    onFocus={(event) => { event.currentTarget.select(); onEnter(); }} onClick={onEnter}
    onChange={(event) => setTyped(event.currentTarget.value)} onBlur={accept}
    onKeyDown={(event) => {
      if (event.key === 'Enter') accept();
      if (event.key === 'Escape' && typed !== null) { event.stopPropagation(); setTyped(null); }
    }} />;
}
