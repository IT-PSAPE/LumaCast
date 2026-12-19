import { Button, Minus, Plus } from '@lumacast/ui';
import { CornersOut } from '@phosphor-icons/react';

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 1.5;
const STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5];

export const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

interface FlowZoomProps {
  zoom: number;
  onZoom: (zoom: number) => void;
  onFit: () => void;
}

export function FlowZoom({ zoom, onZoom, onFit }: FlowZoomProps) {
  const smaller = STEPS.filter((step) => step < zoom - 0.001).at(-1);
  const larger = STEPS.find((step) => step > zoom + 0.001);
  return (
    <div role="group" aria-label="Zoom" className="absolute bottom-4 left-4 flex items-center gap-0.5 rounded-control border border-secondary bg-primary p-0.5">
      <Button.Icon variant="ghost" size="md" label="Zoom out" disabled={smaller === undefined} onClick={() => smaller && onZoom(smaller)}><Minus /></Button.Icon>
      <Button variant="ghost" size="md" aria-label="Zoom to 100%" className="w-12 tabular-nums" onClick={() => onZoom(1)}>{Math.round(zoom * 100)}%</Button>
      <Button.Icon variant="ghost" size="md" label="Zoom in" disabled={larger === undefined} onClick={() => larger && onZoom(larger)}><Plus /></Button.Icon>
      <Button.Icon variant="ghost" size="md" label="Fit to view" onClick={onFit}><CornersOut /></Button.Icon>
    </div>
  );
}
