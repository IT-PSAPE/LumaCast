import type { Histogram as Counts } from '@lumacast/photo-model';
import { cn } from '@lumacast/ui';
import { useEffect } from 'react';
import { useFrame } from '../stage/frames';
import { useFlux, useStore } from '../state/store';
import { activePhoto, activeRecipe } from '../state/view';

const W = 256, H = 72;

/** Smoothed a little, on a square-root scale, so a spike does not flatten the rest. The ends are left out of the height: they are what the corner marks are for. */
function outline(counts: readonly number[], top: number): string {
  const points = counts.map((_, at) => {
    let sum = 0, weight = 0;
    for (let near = Math.max(0, at - 2); near <= Math.min(255, at + 2); near++) { sum += counts[near]!; weight++; }
    return `${at},${(H - Math.min(1, Math.sqrt(sum / weight / top)) * (H - 4)).toFixed(1)}`;
  });
  return `M0,${H}L${points.join('L')}L255,${H}Z`;
}
const peak = (counts: Counts) => Math.max(1, ...[counts.red, counts.green, counts.blue, counts.luminance].map((list) => Math.max(...list.slice(3, 253))));

/** The stage counts what it shows. In the grid there is no stage, so a small picture is counted instead. */
function useGridCounts() {
  const store = useStore(), photo = useFlux((state) => (state.grid ? activePhoto(state) : undefined)), recipe = useFlux(activeRecipe);
  const { shown } = useFrame(photo && recipe ? { id: photo.id, recipe, maxEdge: 512, histogram: true, lane: 'histogram' } : null);
  useEffect(() => { if (shown?.frame.histogram) store.set({ histogram: { id: shown.id, counts: shown.frame.histogram } }); }, [shown, store]);
}

export function Histogram() {
  const store = useStore(), counts = useFlux((state) => (state.histogram && state.histogram.id === state.active ? state.histogram.counts : null)), clipping = useFlux((state) => state.clipping);
  useGridCounts();
  if (!counts) return <div className="h-20 border-b border-secondary" />;
  const top = peak(counts), total = counts.luminance.reduce((sum, count) => sum + count, 0) || 1;
  const lost = (at: number) => Math.max(counts.red[at]!, counts.green[at]!, counts.blue[at]!) / total > 0.0005;
  const toggle = (label: string, at: number, className: string, color: string) => <button type="button" aria-label={label} title={`${label} (J)`} aria-pressed={clipping} onClick={() => store.set({ clipping: !clipping })}
    className={cn('absolute top-0 flex size-6 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-focus-ring', className)}>
    <svg aria-hidden="true" viewBox="0 0 8 8" className={cn('size-2', lost(at) ? color : 'fill-(--border-color-primary)', clipping && 'stroke-(--text-color-primary) stroke-1 overflow-visible')}><path d={at ? 'M0,0H8V8Z' : 'M0,0H8L0,8Z'} /></svg>
  </button>;
  return <div className="relative h-20 border-b border-secondary bg-primary">
    <svg role="img" aria-label="Histogram" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-18 w-full">
      <path d={outline(counts.luminance, top)} className="fill-(--text-color-tertiary) opacity-40" />
      <g className="mix-blend-screen">
        <path d={outline(counts.red, top)} fill="var(--color-red-500)" className="opacity-55 mix-blend-screen" />
        <path d={outline(counts.green, top)} fill="var(--color-green-500)" className="opacity-55 mix-blend-screen" />
        <path d={outline(counts.blue, top)} fill="var(--color-brand-500)" className="opacity-55 mix-blend-screen" />
      </g>
    </svg>
    {toggle('Show lost shadows and highlights', 0, 'left-0', 'fill-brand')}
    {toggle('Show lost highlights and shadows', 255, 'right-0', 'fill-error')}
  </div>;
}
