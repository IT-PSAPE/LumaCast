import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { RangeSlider, cn } from '@lumacast/ui';
import { formatTime } from '@lumacast/media-model';
import { Film, Wave } from './Film';
import { useClock, useSize, type Clock } from './hooks';
import { isTrimValid, moveEdge, spokenTime, timeForKey, type TrimEdge } from './trim';
import {
  clampView, handleWidth, isWholeView, keptBox, smallestView, stepView, timeToX, viewHolding, xToTime, type Span,
} from './view';

const cutStyles = 'pointer-events-none absolute inset-y-0 bg-primary opacity-78';
const focusStyles = 'outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring';
/** How long the bubble stays once the bar is let go. */
const bubbleDelay = 700;

export interface TimelineProps {
  id: string;
  duration: number;
  framesPerSecond?: number;
  look: 'video' | 'sound';
  /** Shape of the pictures. */
  ratio?: number;
  hasSound: boolean;
  /** There is nothing to draw, only the kept part. */
  blank?: boolean;
  clock: Clock;
  trim: Span;
  view: Span;
  locked: boolean;
  /** `done` is false while a handle is still held. */
  onTrim(trim: Span, edge: TrimEdge, done: boolean): void;
  onCancel(): void;
  onSeek(time: number): void;
  onView(view: Span): void;
  className?: string;
}

export function Timeline(props: TimelineProps) {
  const { id, duration, framesPerSecond, look, ratio = 16 / 9, hasSound, blank, clock, trim, view, locked, onTrim, onCancel, onSeek, onView, className } = props;
  const [track, { width }] = useSize();
  const trackElement = useRef<HTMLDivElement | null>(null);
  const playhead = useRef<HTMLDivElement | null>(null);
  const seeking = useRef(false);
  const setTrack = useCallback((element: HTMLDivElement | null) => { trackElement.current = element; track(element); }, [track]);
  const timeAt = (clientX: number) => xToTime(clientX - (trackElement.current?.getBoundingClientRect().left ?? 0), view, width);

  const box = keptBox(trim, view, width);
  const valid = isTrimValid(trim);
  const first: TrimEdge = valid ? 'start' : 'end';
  const last: TrimEdge = valid ? 'end' : 'start';

  const press = (event: PointerEvent) => {
    if (locked || event.button !== 0) return;
    event.preventDefault();
    trackElement.current?.setPointerCapture(event.pointerId);
    playhead.current?.focus({ preventScroll: true });
    seeking.current = true;
    onSeek(timeAt(event.clientX));
  };
  const release = () => { seeking.current = false; };

  const handle = (edge: TrimEdge, left: number) => <Handle key={edge} edge={edge} left={left} trim={trim} view={view} width={width}
    duration={duration} framesPerSecond={framesPerSecond} invalid={!valid} locked={locked} onTrim={onTrim} onCancel={onCancel} onView={onView} />;

  return <div className={cn('flex flex-col gap-2', className)}>
    <div ref={setTrack} onPointerDown={press} onPointerMove={(event) => { if (seeking.current) onSeek(timeAt(event.clientX)); }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      className={cn('relative min-h-0 flex-1 touch-none select-none overflow-hidden rounded-control', look === 'sound' || blank ? 'bg-brand-soft' : 'bg-secondary', locked && 'opacity-45')}>
      {look === 'video' && !blank ? <Film id={id} view={view} width={width} duration={duration} ratio={ratio} locked={locked} /> : null}
      {hasSound && !blank ? <Wave id={id} view={view} width={width} duration={duration} look={look} locked={locked} /> : null}
      <div className={cn(cutStyles, 'left-0')} style={{ width: Math.max(0, box.left) }} />
      <div className={cn(cutStyles, 'right-0')} style={{ width: Math.max(0, width - box.right) }} />
      <div className={cn('pointer-events-none absolute inset-y-0 rounded-control border-y-3', valid ? 'border-brand' : 'border-error')}
        style={{ left: box.left, width: Math.max(0, box.right - box.left) }} />
      {box.hasLeft ? handle(first, box.left) : null}
      {box.hasRight ? handle(last, box.right - handleWidth) : null}
      <Playhead element={playhead} clock={clock} view={view} width={width} duration={duration} framesPerSecond={framesPerSecond} locked={locked} onSeek={onSeek} onView={onView} />
    </div>
    <ViewBar view={view} duration={duration} disabled={locked} onView={onView} />
  </div>;
}

interface HandleProps extends Pick<TimelineProps, 'trim' | 'view' | 'duration' | 'framesPerSecond' | 'locked' | 'onTrim' | 'onCancel' | 'onView'> {
  edge: TrimEdge;
  left: number;
  width: number;
  invalid: boolean;
}

function Handle({ edge, left, trim, view, width, duration, framesPerSecond, invalid, locked, onTrim, onCancel, onView }: HandleProps) {
  /** The kept part when the handle was taken hold of, and where it was taken hold of. */
  const grab = useRef<{ trim: Span; x: number; moved?: Span } | null>(null);
  const time = trim[edge];

  const move = (event: PointerEvent) => {
    const held = grab.current;
    if (!held) return;
    const x = timeToX(held.trim[edge], view, width) + event.clientX - held.x;
    const next = moveEdge(held.trim, edge, xToTime(x, view, width), duration);
    if (!held.moved && event.clientX === held.x) return;
    held.moved = next;
    onTrim(next, edge, false);
  };
  const end = (keep: boolean) => {
    const held = grab.current;
    grab.current = null;
    if (!held?.moved) return;
    if (keep) onTrim(held.moved, edge, true);
    else onCancel();
  };
  const step = (event: KeyboardEvent) => {
    if (locked || event.altKey || event.metaKey || event.ctrlKey) return;
    const wanted = timeForKey(event.key, event.shiftKey, time, { start: 0, end: duration }, framesPerSecond);
    if (wanted === null) return;
    event.preventDefault();
    const next = moveEdge(trim, edge, wanted, duration);
    onView(viewHolding(view, next[edge], duration));
    onTrim(next, edge, true);
  };

  return <div role="slider" tabIndex={locked ? -1 : 0} aria-label={edge === 'start' ? 'Start' : 'End'} aria-disabled={locked || undefined}
    aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} aria-valuetext={spokenTime(time)} aria-invalid={invalid || undefined}
    onPointerDown={(event) => {
      if (locked || event.button !== 0) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      grab.current = { trim, x: event.clientX };
    }}
    onPointerMove={move} onPointerUp={() => end(true)} onPointerCancel={() => end(false)} onLostPointerCapture={() => end(true)} onKeyDown={step}
    className={cn('absolute inset-y-0 flex touch-none items-center justify-center', locked ? '' : 'cursor-ew-resize', invalid ? 'bg-error' : 'bg-brand', focusStyles,
      (edge === 'start') === !invalid ? 'rounded-l-control' : 'rounded-r-control')}
    style={{ left, width: handleWidth }}>
    <span className="h-5 w-0.5 rounded-[1px] bg-primary" />
  </div>;
}

interface PlayheadProps extends Pick<TimelineProps, 'clock' | 'view' | 'duration' | 'framesPerSecond' | 'locked' | 'onSeek' | 'onView'> {
  element: { current: HTMLDivElement | null };
  width: number;
}

function Playhead({ element, clock, view, width, duration, framesPerSecond, locked, onSeek, onView }: PlayheadProps) {
  // Whole pixels are enough, and leave most animation frames with nothing to redraw.
  const x = useClock(clock, (time) => Math.round(timeToX(time, view, width)));
  const spoken = useClock(clock, (time) => Math.round(time * 10) / 10);
  const step = (event: KeyboardEvent) => {
    if (locked || event.altKey || event.metaKey || event.ctrlKey) return;
    const next = timeForKey(event.key, event.shiftKey, clock.time, { start: 0, end: duration }, framesPerSecond);
    if (next === null) return;
    event.preventDefault();
    onView(viewHolding(view, next, duration));
    onSeek(next);
  };
  const inView = x >= -1 && x <= width + 1;
  return <div ref={(node) => { element.current = node; }} role="slider" tabIndex={locked ? -1 : 0} aria-label="Playhead" aria-disabled={locked || undefined}
    aria-valuemin={0} aria-valuemax={duration} aria-valuenow={spoken} aria-valuetext={spokenTime(spoken)} onKeyDown={step}
    className={cn('pointer-events-none absolute inset-y-0 left-0 w-0.5 bg-(--text-color-primary)', focusStyles, 'focus-visible:ring-offset-0 focus-visible:outline-2 focus-visible:outline-focus-ring', !inView && 'opacity-0')}
    style={{ transform: `translateX(${Math.max(0, Math.min(width - 2, x - 1))}px)` }} />;
}

/** The bar under the timeline: which part of the file it shows. */
function ViewBar({ view, duration, disabled, onView }: { view: Span; duration: number; disabled: boolean; onView(view: Span): void }) {
  const [adjusting, setAdjusting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (next: Span) => {
    clearTimeout(timer.current);
    setAdjusting(true);
    onView(next);
  };
  const settle = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAdjusting(false), bubbleDelay);
  };
  const roomRight = view.end / duration < 0.75;
  // The bar's handles travel 8px short of its ends and its fill reaches 8px past them; the bubble stands 8px clear of the fill.
  const beside = (share: number) => `calc(24px + (100% - 16px) * ${share})`;
  // A step of the slider has to suit a pointer, which is far too fine for keys, so keys move by tenths of the view.
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !event.key.startsWith('Arrow')) return;
    const inputs = [...event.currentTarget.querySelectorAll('input')];
    const index = inputs.indexOf(event.target as HTMLInputElement);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const steps = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1;
    change(stepView(view, event.shiftKey ? 'all' : index === 0 ? 'start' : 'end', steps, duration));
    settle();
  };
  return <div className="relative shrink-0" onKeyDownCapture={step}
    onDoubleClick={() => { if (!disabled) onView({ start: 0, end: duration }); }}>
    <RangeSlider size="sm" value={[view.start, view.end]} min={0} max={duration} step={Math.min(0.1, smallestView(duration) / 10)} minRange={smallestView(duration)}
      disabled={disabled} startLabel="Start of the part shown" endLabel="End of the part shown" formatValue={spokenTime}
      onValueChange={([start, end]) => change(clampView({ start, end }, duration))} onCommit={settle} onCancel={settle} />
    {adjusting && !isWholeView(view, duration) ? <div role="status"
      className="pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 whitespace-nowrap rounded-container border border-primary bg-primary px-2 py-1 text-body-sm text-primary shadow-md"
      style={roomRight ? { left: beside(view.end / duration) } : { right: beside(1 - view.start / duration) }}>
      Showing {formatTime(view.start)} to {formatTime(view.end)}
    </div> : null}
  </div>;
}
