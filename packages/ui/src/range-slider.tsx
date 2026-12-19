import { useId, useRef, type ReactNode } from 'react';
import { Slider as BaseSlider } from '@base-ui/react/slider';
import { cn } from './cn';
import { useFieldContext } from './field';
import { BarLabel, BarValue, FILL_STYLES, HANDLE_STYLES, INSET, SizeContext, barStyles, fillSpan } from './slider-bar';
import { controlFocusStyles } from './use-slider-interaction';
import { normalizeRangeEdge, useRangeSliderPointer } from './use-range-slider-pointer';

export type RangeValue = readonly [start: number, end: number];

export interface RangeSliderProps {
  /** `[in, out]`. */
  value: RangeValue;
  /** Fires continuously while dragging or stepping. */
  onValueChange: (value: [number, number]) => void;
  /** Fires once on pointer release or keyboard settle. */
  onCommit?: (value: [number, number]) => void;
  /** A pointer edit was interrupted; discard its uncommitted preview. */
  onCancel?: () => void;
  min?: number;
  max?: number;
  step?: number;
  /** Smallest allowed distance between the handles, in value units. Defaults to one `step`. */
  minRange?: number;
  /** Height of the bar: the same 24px and 28px as a Select or NumberField. */
  size?: 'sm' | 'md';
  /** The slider's name, shown inside the bar. Leave it out when a Field or the surroundings already name it. */
  label?: string;
  /** `RangeSlider.Value`, shown inside the bar on the right. */
  children?: ReactNode;
  /** Whether dragging the filled region moves the whole range. Defaults to true. */
  draggableRange?: boolean;
  disabled?: boolean;
  /** Full accessible names of the two handles (include what is being trimmed); default to `In`/`Out`. */
  startLabel?: string;
  endLabel?: string;
  /** Spoken form of a handle value (`aria-valuetext`). */
  formatValue?: (value: number) => string;
  id?: string;
  className?: string;
}

// Words never take a press, so one on a word still reaches the fill or the bar beneath it.
const PASS_THROUGH = 'pointer-events-none';
// The keyboard's handle is as bright as a hovered one; the bar carries the focus ring.
const handleFocusStyles = 'has-[input:focus-visible]:bg-(--text-color-primary)';
// The hit area reaches past the 2px handle so it is easy to grab; a press elsewhere picks the nearest handle.
const HANDLE_HIT = 'after:absolute after:-inset-x-1.5 after:-inset-y-1.5 after:content-[""]';

function RangeSliderRoot({
  value,
  onValueChange,
  onCommit,
  onCancel,
  min = 0,
  max = 100,
  step = 1,
  minRange,
  size = 'md',
  label,
  children,
  draggableRange = true,
  disabled,
  startLabel = 'In',
  endLabel = 'Out',
  formatValue,
  id,
  className,
}: RangeSliderProps) {
  const field = useFieldContext();
  const generatedId = useId();
  const ids = field ?? { id: id ?? generatedId, describedBy: undefined, invalid: false };
  const span = max - min || 1;
  const gap = Math.max(minRange ?? step, 0);
  const toPercent = (v: number) => Math.min(100, Math.max(0, ((v - min) / span) * 100));
  const [start, end] = value;
  const left = toPercent(start);
  const right = toPercent(end);

  const pointer = useRangeSliderPointer({ value, min, max, step, gap, disabled, draggableRange, onValueChange, onCommit, onCancel });
  const settled = useRef<[number, number] | null>(null);
  const normalize = (next: readonly number[], activeIndex?: number): [number, number] | null => {
    const index = activeIndex === 0 || activeIndex === 1 ? activeIndex : next[0] !== start ? 0 : 1;
    return normalizeRangeEdge(next[index]!, value, index, min, max, step, gap);
  };

  const thumbProps = (index: 0 | 1, name: string) => ({
    index,
    ref: pointer.thumbs[index],
    inputRef: pointer.inputs[index],
    onPointerDown: (event: Parameters<NonNullable<BaseSlider.Thumb.Props['onPointerDown']>>[0]) => event.preventBaseUIHandler(),
    'data-dragging': pointer.draggingThumb === index ? '' : undefined,
    'aria-label': field && index === 0 ? undefined : name,
    'aria-labelledby': field && index === 0 ? field.labelledBy : undefined,
    'aria-describedby': ids.describedBy,
    'aria-invalid': ids.invalid || undefined,
    getAriaValueText: formatValue ? (_formatted: string, v: number) => formatValue(v) : undefined,
    className: cn(HANDLE_STYLES, HANDLE_HIT, !pointer.pointerFocus && handleFocusStyles),
  });

  const fill = fillSpan(left, right);

  return (
    <BaseSlider.Root
      value={[start, end]}
      min={min}
      max={max}
      step={step}
      largeStep={Math.max(step, (max - min) / 10)}
      minStepsBetweenValues={0}
      thumbCollisionBehavior="none"
      disabled={disabled}
      onValueChange={(next, details) => {
        if (!pointer.permitsDiscrete(details.event)) { details.cancel(); return; }
        pointer.cancel();
        const normalized = normalize(Array.isArray(next) ? next : [next, next], details.activeThumbIndex);
        if (!normalized) { details.cancel(); return; }
        settled.current = normalized;
        onValueChange(normalized);
      }}
      onValueCommitted={onCommit ? (next, details) => {
        if (!pointer.permitsDiscrete(details.event)) return;
        const normalized = settled.current ?? normalize(Array.isArray(next) ? next : [next, next]);
        settled.current = null;
        if (normalized) onCommit(normalized);
      } : undefined}
      className={cn('w-full min-w-0 data-disabled:opacity-50', className)}
    >
      <BaseSlider.Control
        {...pointer.controlHandlers}
        className={cn('group', barStyles({ size, invalid: ids.invalid }), !pointer.pointerFocus && controlFocusStyles)}
      >
        {label && <BarLabel size={size} className={PASS_THROUGH}>{label}</BarLabel>}
        <SizeContext.Provider value={size}>{children}</SizeContext.Provider>
        {/* The handles travel inside the bar's 8px inset, so the pointer maths measure this track and not the bar. */}
        <BaseSlider.Track ref={pointer.trackRef} className="absolute inset-y-0" style={{ position: 'absolute', insetInline: INSET }}>
          {/* The see-through tint is drawn over the words; the layer that takes the drag sits under them and under the handles. */}
          <div aria-hidden="true" className={cn(FILL_STYLES, PASS_THROUGH)} style={fill} />
          {draggableRange ? (
            <div
              data-range-drag=""
              className={cn('absolute inset-y-0 rounded-control', disabled ? '' : 'cursor-grab active:cursor-grabbing')}
              style={fill}
            />
          ) : null}
          <BaseSlider.Thumb id={ids.id} {...thumbProps(0, startLabel)} />
          <BaseSlider.Thumb {...thumbProps(1, endLabel)} />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}

/** The current range, shown inside the bar on the right. */
function RangeSliderValue({ children, className }: { children: ReactNode; className?: string }) {
  return <BarValue className={cn(PASS_THROUGH, className)}>{children}</BarValue>;
}

export const RangeSlider = Object.assign(RangeSliderRoot, { Value: RangeSliderValue });
