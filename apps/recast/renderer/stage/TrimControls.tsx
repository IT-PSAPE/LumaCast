import { useState } from 'react';
import { Pause, Play } from '@phosphor-icons/react';
import { Button, Input, SegmentedControl } from '@lumacast/ui';
import { formatTime, parseTime } from '@lumacast/media-model';
import { PART_LIMIT } from '../../shared/parts';
import { useWideBar } from '../use-media';
import { useClock, type Clock } from './hooks';
import { isTrimValid, type TrimEdge } from './trim';
import type { Span } from './view';

export interface PartControls {
  count: number;
  /** What the playhead is in, for a screen reader. */
  place: string;
  /** At a split, the button takes it away again. */
  atSplit: boolean;
  canSplit: boolean;
  /** In something left out, the button puts it back. */
  inGap: boolean;
  canRemove: boolean;
  separate: boolean;
  onSplit(): void;
  onRemove(): void;
  onSeparate(separate: boolean): void;
}

export interface TrimControlsProps {
  clock: Clock;
  /** The part the time fields are about, or what is left out where the playhead is. */
  trim: Span;
  /** Length of the result in seconds. */
  length: number;
  duration: number;
  tenths: boolean;
  playing: boolean;
  playable: boolean;
  locked: boolean;
  fieldsOff: boolean;
  /** False where there is no part whose start or end could be set. */
  canStart: boolean;
  canEnd: boolean;
  /** Only for a video. */
  parts?: PartControls;
  onToggle(): void;
  onSet(edge: TrimEdge): void;
  onEdge(edge: TrimEdge, time: number): void;
  /** A time field was entered, so its end should be in view. */
  onReveal(edge: TrimEdge): void;
  onLeave(): void;
}

export function TrimControls(props: TrimControlsProps) {
  const { clock, trim, length, duration, tenths, playing, playable, locked, fieldsOff, canStart, canEnd, parts, onToggle, onSet, onEdge, onReveal, onLeave } = props;
  const wide = useWideBar();
  const valid = isTrimValid(trim);
  const time = useClock(clock, (now) => formatTime(now, { tenths }));
  const field = (edge: TrimEdge) => <TimeField label={edge === 'start' ? 'Start time' : 'End time'} value={formatTime(trim[edge], { tenths })}
    disabled={locked || fieldsOff} invalid={!valid && edge === 'end'} onEnter={() => onReveal(edge)} onLeave={onLeave} onTime={(next) => onEdge(edge, Math.min(next, duration))} />;
  const buttons = parts ? <PartButtons parts={parts} locked={locked} /> : null;
  const result = parts && parts.count > 1 ? <ResultChoice parts={parts} locked={locked} /> : null;

  return <div className="flex shrink-0 flex-col gap-3">
    <div className="flex h-8 items-center gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Button.Icon label={playing ? 'Pause' : 'Play'} disabled={locked || !playable || !valid} onClick={onToggle}>
          {playing ? <Pause weight="regular" /> : <Play weight="regular" />}
        </Button.Icon>
        <span className={`text-label-md tabular-nums text-primary ${locked ? 'opacity-50' : ''}`}>{time}</span>
        {wide ? buttons : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button disabled={locked || !canStart} onClick={() => onSet('start')}>Set Start</Button>
        {field('start')}
        <span className="text-body-md text-tertiary">to</span>
        {field('end')}
        <Button disabled={locked || !canEnd} onClick={() => onSet('end')}>Set End</Button>
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-3">
        <div role="status" className={`min-w-0 truncate text-right text-body-md tabular-nums ${valid ? 'text-tertiary' : 'text-error'}`}>
          {valid ? `${formatTime(length, { tenths })} kept` : 'Set the end after the start'}
        </div>
        {wide ? result : null}
      </div>
    </div>
    {!wide && parts ? <div className="flex h-8 items-center justify-between gap-3">{buttons}{result}</div> : null}
    {parts ? <span role="status" className="sr-only">{parts.place}</span> : null}
  </div>;
}

/** Each button is also the way back from what it did. The second press of a double click would undo the first. */
function PartButtons({ parts, locked }: { parts: PartControls; locked: boolean }) {
  const { count, atSplit, canSplit, inGap, canRemove, onSplit, onRemove } = parts;
  const full = count >= PART_LIMIT && !atSplit ? `Up to ${PART_LIMIT} parts` : undefined;
  return <div className="flex shrink-0 items-center gap-2">
    <span title={full}><Button className="w-25" disabled={locked || !(atSplit || canSplit)} onClick={(event) => { if (event.detail < 2) onSplit(); }}>{atSplit ? 'Remove Split' : 'Split'}</Button></span>
    <span title={inGap ? full : undefined}><Button className="w-25" disabled={locked || !canRemove} onClick={(event) => { if (event.detail < 2) onRemove(); }}>{inGap ? 'Put Back' : 'Remove Part'}</Button></span>
  </div>;
}

function ResultChoice({ parts: { separate, onSeparate }, locked }: { parts: PartControls; locked: boolean }) {
  return <SegmentedControl label="Export as" className="shrink-0" value={separate ? 'separate' : 'joined'} onValueChange={(value) => onSeparate(value === 'separate')}>
    <SegmentedControl.Label value="joined" disabled={locked}>Joined</SegmentedControl.Label>
    <SegmentedControl.Label value="separate" disabled={locked}>Separate</SegmentedControl.Label>
  </SegmentedControl>;
}

function TimeField({ label, value, disabled, invalid, onEnter, onLeave, onTime }: {
  label: string; value: string; disabled: boolean; invalid: boolean; onEnter(): void; onLeave(): void; onTime(time: number): void;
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
    onChange={(event) => setTyped(event.currentTarget.value)} onBlur={() => { accept(); onLeave(); }}
    onKeyDown={(event) => {
      if (event.key === 'Enter') accept();
      if (event.key === 'Escape' && typed !== null) { event.stopPropagation(); setTyped(null); }
    }} />;
}
