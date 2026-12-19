import { useRef, type PointerEvent, type KeyboardEvent, type ReactNode } from 'react';
import { AlignBottom, AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignRight, AlignTop, CornersOut, Crosshair } from '@phosphor-icons/react';
import { FieldPrefix, FieldSuffix, InspectorSection, Label, NumberField, Toolbar, ArrowCounterClockwise, ArrowUUpLeft } from '@lumacast/ui';
import type { StreamPlatform } from '@lumacast/stream-model';
import type { StreamSource } from '@lumacast/stream-model';

interface TransformFieldSpec {
  key: keyof StreamSource['transform'];
  label: string;
  prefix: ReactNode;
  min: number;
  max: number;
  suffix?: string;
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
const ROTATION: TransformFieldSpec = { key: 'rotation', label: 'Rotation', prefix: <ArrowCounterClockwise className="size-icon-sm" />, min: -180, max: 180, suffix: '°' };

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
  const shift = platform === 'darwin' ? '⇧' : 'Shift+';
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
    if (locked || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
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

  const field = ({ key, label, prefix, min, max, suffix }: TransformFieldSpec) => (
    <NumberField
      key={key} aria-label={label} disabled={locked} min={min} max={max} step={1}
      value={transform[key] ?? 0} onValueChange={(value) => onUpdateSourceTransform(source.id, key, String(value))}
    >
      <FieldPrefix>{prefix}</FieldPrefix>
      {suffix && <FieldSuffix>{suffix}</FieldSuffix>}
    </NumberField>
  );

  const alignTo = (axis: 'x' | 'y', position: 0 | 0.5 | 1) => {
    const free = axis === 'x' ? safeCanvasWidth - transform.width : safeCanvasHeight - transform.height;
    onUpdateSourceTransform(source.id, axis, String(Math.round(free * position)));
  };

  return (
    <InspectorSection id="transform">
      <InspectorSection.Header>Transform</InspectorSection.Header>
      <InspectorSection.Body>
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
        <InspectorSection.Row columns={2}>
          <Toolbar variant="segmented" label="Align horizontally">
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Align left" title="Align left" onClick={() => alignTo('x', 0)}><AlignLeft className="size-icon-md" /></Toolbar.Button>
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Align center" title="Align center" onClick={() => alignTo('x', 0.5)}><AlignCenterHorizontal className="size-icon-md" /></Toolbar.Button>
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Align right" title="Align right" onClick={() => alignTo('x', 1)}><AlignRight className="size-icon-md" /></Toolbar.Button>
          </Toolbar>
          <Toolbar variant="segmented" label="Align vertically">
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Align top" title="Align top" onClick={() => alignTo('y', 0)}><AlignTop className="size-icon-md" /></Toolbar.Button>
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Align middle" title="Align middle" onClick={() => alignTo('y', 0.5)}><AlignCenterVertical className="size-icon-md" /></Toolbar.Button>
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Align bottom" title="Align bottom" onClick={() => alignTo('y', 1)}><AlignBottom className="size-icon-md" /></Toolbar.Button>
          </Toolbar>
        </InspectorSection.Row>
        {FIELD_ROWS.map((row) => <InspectorSection.Row key={row[0].key} columns={2}>{row.map(field)}</InspectorSection.Row>)}
        <InspectorSection.Row columns={2}>
          {field(ROTATION)}
          <Toolbar variant="segmented" label="Placement">
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Fit to Canvas" title={`Fit to Canvas (${shift}F)`} onClick={() => onFitSource(source)}><CornersOut /></Toolbar.Button>
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Center" title={`Center (${shift}C)`} onClick={() => onCenterSource(source)}><Crosshair /></Toolbar.Button>
            <Toolbar.Button icon variant="ghost" disabled={locked} label="Reset" title={`Reset (${shift}R)`} onClick={() => onResetTransform(source)}><ArrowUUpLeft /></Toolbar.Button>
          </Toolbar>
        </InspectorSection.Row>
      </InspectorSection.Body>
    </InspectorSection>
  );
}
