import { createContext, useContext, type CSSProperties, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';

// The bar Slider and RangeSlider share: a field-sized track with the name and value inside it, a see-through fill
// and 2 x 12px handles that stop 8px short of each end.

/** The handles stop this far (px) short of each end, so a handle always sits inside the fill. */
export const INSET = 8;

export const barStyles = cv({
  base: 'relative isolate flex w-full touch-none items-center justify-between rounded-control bg-tertiary text-label-sm data-disabled:cursor-not-allowed',
  variants: {
    size: { sm: 'h-control-sm', md: 'h-control-md' },
    invalid: { true: 'ring-1 ring-error', false: '' },
  },
});

// Text sits above the dots and hides the ones behind it.
const textStyles = cv({
  base: 'relative select-none bg-tertiary',
  variants: {
    part: { label: 'min-w-0 truncate rounded-control pr-2 text-tertiary', value: 'ml-auto shrink-0 rounded-control pl-2 tabular-nums text-primary' },
    size: { sm: '', md: '' },
  },
  compoundVariants: [
    { part: 'label', size: 'sm', class: 'pl-2' },
    { part: 'label', size: 'md', class: 'pl-3' },
    { part: 'value', size: 'sm', class: 'pr-2' },
    { part: 'value', size: 'md', class: 'pr-3' },
  ],
});

// The words themselves sit above the handle too, so it slips behind them instead of crossing a letter or digit.
const WORDS = 'relative z-1 -mx-0.5 bg-tertiary px-0.5';

/** The see-through fill, drawn over the text so the text stays readable on both sides of its edge. */
export const FILL_STYLES = 'pointer-events-none absolute inset-y-0 z-2 rounded-control bg-(--text-color-primary)/10';

export const HANDLE_STYLES = 'h-3 w-0.5 rounded-hairline bg-(--text-color-tertiary) outline-none group-hover:bg-(--text-color-primary) data-dragging:bg-(--text-color-primary)';

export const SizeContext = createContext<'sm' | 'md'>('md');

/** Fill from `start` to `end` (percentages of the travel), reaching INSET past each. */
export function fillSpan(start: number, end: number): CSSProperties {
  return { insetInlineStart: `calc(${start}% - ${INSET}px)`, width: `calc(${end - start}% + ${INSET * 2}px)` };
}

export function BarLabel({ id, size, children, className }: { id?: string; size: 'sm' | 'md'; children: ReactNode; className?: string }) {
  return <span id={id} className={cn(textStyles({ part: 'label', size }), className)}><span className={WORDS}>{children}</span></span>;
}

// A press anywhere at the end of the bar is on the number, whatever lies over it: the fill, the track and the handle.
const VALUE_HIT = 'flex items-center self-stretch before:absolute before:inset-0 before:z-3 before:content-[""]';

/** The current value, shown inside the bar on the right. */
export function BarValue({ children, className }: { children: ReactNode; className?: string }) {
  return <output className={cn(textStyles({ part: 'value', size: useContext(SizeContext) }), VALUE_HIT, className)}><span className={WORDS}>{children}</span></output>;
}
