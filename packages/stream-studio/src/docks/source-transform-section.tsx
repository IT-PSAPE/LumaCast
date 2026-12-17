import { useRef, type PointerEvent, type KeyboardEvent, type ReactNode } from 'react';
import { CornersOut, Crosshair } from '@phosphor-icons/react';
import { InspectorSection, Label, NumberField, Toolbar, ArrowCounterClockwise, ArrowUUpLeft } from '@lumacast/ui';
import { primaryShortcutLabel, type StreamPlatform } from '@lumacast/stream-model';
import type { StreamSource } from '@lumacast/stream-model';
import { FieldPrefix, SourcePropertySection } from './source-property-section';

interface TransformFieldSpec {
  key: keyof StreamSource['transform'];
  label: string;
  prefix: ReactNode;
  min: number;
  max: number;
}

const FIELD_ROWS: ReadonlyArray<readonly TransformFieldSpec[]> = [
  [
    { key: 'x', label: 'Position X', prefix: 'X', min: -32768, max: 32768 },
    { key: 'y', label: 'Position Y', prefix: 'Y', min: -32768, max: 32768 },
  ],
  [
    { key: 'width', label: 'Width', prefix: 'W', min: 1, max: 32768 },
    { key: 'height', label: 'Height', prefix: 'H', min: 1, max: 32768 },
  ],
];
const ROTATION: TransformFieldSpec = { key: 'rotation', label: 'Rotation', prefix: <ArrowCounterClockwise className="size-icon-sm" />, min: -180, max: 180 };

interface TransformDrag {
  pointerId: number;
  clientX: number;
  clientY: number;
  previewWidth: number;
  previewHeight: number;
  sourceX: number;
  sourceY: number;
  lastX: number;
  lastY: number;
}

export interface SourceTransformSectionProps {
  source: StreamSource;
  canvasWidth: number;
  canvasHeight: number;
  platform: StreamPlatform;
  onUpdateSourceTransform: (sourceId: string, key: keyof StreamSource['transform'], rawValue: string) => void;
  onFitSource: (source: StreamSource) => void;
  onCenterSource: (source: StreamSource) => void;
  onResetTransform: (source: StreamSource) => void;
}

/** A canvas-relative placement map paired with precise transform fields. */
export function SourceTransformSection({
  source,
  canvasWidth,
  canvasHeight,
  platform,
  onUpdateSourceTransform,
  onFitSource,
  onCenterSource,
  onResetTransform,
}: SourceTransformSectionProps) {
  const { transform } = source;
  const locked = source.locked === true;
  const drag = useRef<TransformDrag | null>(null);
  const safeCanvasWidth = Math.max(1, canvasWidth);
  const safeCanvasHeight = Math.max(1, canvasHeight);
  const previewWidth = Math.max(48, Math.min(156, (96 * safeCanvasWidth) / safeCanvasHeight));

  const updatePosition = (x: number, y: number) => {
    onUpdateSourceTransform(source.id, 'x', String(x));
    onUpdateSourceTransform(source.id, 'y', String(y));
  };

  const onPreviewPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (locked || event.button !== 0) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    drag.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      previewWidth: bounds.width,
      previewHeight: bounds.height,
      sourceX: transform.x,
      sourceY: transform.y,
      lastX: transform.x,
      lastY: transform.y,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };

  const onPreviewPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const activeDrag = drag.current;
    if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
    const x = Math.round(activeDrag.sourceX + ((event.clientX - activeDrag.clientX) / activeDrag.previewWidth) * safeCanvasWidth);
    const y = Math.round(activeDrag.sourceY + ((event.clientY - activeDrag.clientY) / activeDrag.previewHeight) * safeCanvasHeight);
    if (x === activeDrag.lastX && y === activeDrag.lastY) return;
    activeDrag.lastX = x;
    activeDrag.lastY = y;
    updatePosition(x, y);
  };

  const onPreviewPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };

  const onPreviewKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 1;
    let x = transform.x;
    let y = transform.y;
    if (event.key === 'ArrowLeft') x -= step;
    else if (event.key === 'ArrowRight') x += step;
    else if (event.key === 'ArrowUp') y -= step;
    else if (event.key === 'ArrowDown') y += step;
    else return;
    event.preventDefault();
    updatePosition(x, y);
  };

  const field = ({ key, label, prefix, min, max }: TransformFieldSpec) => (
    <NumberField
      key={key} size="lg" className="flex-1" aria-label={label} disabled={locked} min={min} max={max} step={1}
      value={transform[key] ?? 0} onValueChange={(value) => onUpdateSourceTransform(source.id, key, String(value))}
    >
      <FieldPrefix>{prefix}</FieldPrefix>
    </NumberField>
  );

  return (
    <SourcePropertySection id="transform" title="Transform">
      <div className="flex min-w-0 items-center gap-3">
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- A labelled 2D canvas control uses pointer drag and arrow keys; native slider semantics are one-dimensional. */}
        <div
          className="source-transform-preview"
          title="Drag to position · Shift + arrows = 10 px"
          style={{ width: `${previewWidth}px`, aspectRatio: `${safeCanvasWidth} / ${safeCanvasHeight}` }}
          role="group"
          tabIndex={locked ? -1 : 0}
          aria-disabled={locked}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          aria-label={`Canvas placement for ${source.name}: position ${transform.x}, ${transform.y} on a ${safeCanvasWidth} by ${safeCanvasHeight} canvas. Drag or use arrow keys to reposition; hold Shift to move 10 pixels.`}
          onPointerDown={onPreviewPointerDown}
          onPointerMove={onPreviewPointerMove}
          onPointerUp={onPreviewPointerEnd}
          onPointerCancel={onPreviewPointerEnd}
          onLostPointerCapture={onPreviewPointerEnd}
          onKeyDown={onPreviewKeyDown}
        >
          <span
            className="source-transform-preview-box bg-brand-soft"
            aria-hidden="true"
            style={{
              left: `${(transform.x / safeCanvasWidth) * 100}%`,
              top: `${(transform.y / safeCanvasHeight) * 100}%`,
              width: `${(transform.width / safeCanvasWidth) * 100}%`,
              height: `${(transform.height / safeCanvasHeight) * 100}%`,
              transform: `rotate(${transform.rotation ?? 0}deg)`,
            }}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5" aria-hidden="true">
          <Label.sm tone="muted">Canvas</Label.sm>
          <Label.sm tone="primary">{safeCanvasWidth} × {safeCanvasHeight}</Label.sm>
        </div>
      </div>
      {FIELD_ROWS.map((row) => <InspectorSection.Row key={row[0].key} columns={2}>{row.map(field)}</InspectorSection.Row>)}
      <InspectorSection.Row columns={2}>
        {field(ROTATION)}
        <Toolbar variant="segmented" label="Placement">
          <Toolbar.Button icon variant="ghost" disabled={locked} label="Fit to Canvas" title={`Fit to Canvas (${primaryShortcutLabel(platform, 'F')})`} onClick={() => onFitSource(source)}><CornersOut /></Toolbar.Button>
          <Toolbar.Button icon variant="ghost" disabled={locked} label="Center" title={`Center (${primaryShortcutLabel(platform, 'D')})`} onClick={() => onCenterSource(source)}><Crosshair /></Toolbar.Button>
          <Toolbar.Button icon variant="ghost" disabled={locked} label="Reset" title={`Reset (${primaryShortcutLabel(platform, 'R')})`} onClick={() => onResetTransform(source)}><ArrowUUpLeft /></Toolbar.Button>
        </Toolbar>
      </InspectorSection.Row>
    </SourcePropertySection>
  );
}
