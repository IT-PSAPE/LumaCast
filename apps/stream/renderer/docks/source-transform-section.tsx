import { useRef, type PointerEvent, type KeyboardEvent } from 'react';
import { Field, Button, NumberField, Label, Section } from '@lumacast/ui';
import { primaryShortcutLabel, type StreamPlatform } from '../../shared/platform-capabilities';
import type { StreamSource } from '../../shared/desktop-api';

const TRANSFORM_FIELDS = [
  { key: 'x', label: 'Position X', min: -32768 },
  { key: 'y', label: 'Position Y', min: -32768 },
  { key: 'width', label: 'Width', min: 1 },
  { key: 'height', label: 'Height', min: 1 },
] as const;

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

  return (
    <Section density="compact" className="source-property-section source-transform-section">
      <Section.Header>Transform</Section.Header>
      <Section.Body className="source-transform-body">
        <div className="source-transform-preview-row">
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- A labelled 2D canvas control uses pointer drag and arrow keys; native slider semantics are one-dimensional. */}
          <div
            className="source-transform-preview"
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
          <div className="source-transform-preview-info" aria-hidden="true">
            <Label.xs tone="muted">Canvas</Label.xs>
            <Label.sm tone="primary">{safeCanvasWidth} × {safeCanvasHeight}</Label.sm>
            <Label.xs tone="muted">Drag to position · Shift + arrows = 10 px</Label.xs>
          </div>
        </div>
        <div className="source-transform-grid">
          {TRANSFORM_FIELDS.map(({ key, label, min }) => <Field key={key} disabled={locked}>
            <Field.Label>{label}</Field.Label>
            <NumberField
              size="sm"
              disabled={locked}
              min={min}
              max={32768}
              step={1}
              value={transform[key]}
              onValueChange={(value) => onUpdateSourceTransform(source.id, key, String(value))}
            />
          </Field>)}
          <Field disabled={locked}>
            <Field.Label>Rotation</Field.Label>
            <NumberField
              size="sm"
              disabled={locked}
              min={-180}
              max={180}
              step={1}
              value={transform.rotation ?? 0}
              onValueChange={(value) => onUpdateSourceTransform(source.id, 'rotation', String(value))}
            />
          </Field>
        </div>
        <div className="transform-actions">
          <Button size="xs" variant="outline" title={`Fit to Canvas (${primaryShortcutLabel(platform, 'F')})`} disabled={locked} onClick={() => onFitSource(source)}>Fit to Canvas</Button>
          <Button size="xs" variant="outline" title={`Center (${primaryShortcutLabel(platform, 'D')})`} disabled={locked} onClick={() => onCenterSource(source)}>Center</Button>
          <Button size="xs" variant="outline" title={`Reset (${primaryShortcutLabel(platform, 'R')})`} disabled={locked} onClick={() => onResetTransform(source)}>Reset</Button>
        </div>
      </Section.Body>
    </Section>
  );
}
