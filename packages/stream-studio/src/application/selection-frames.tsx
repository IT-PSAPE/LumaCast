import type { SourceTransform, StreamSource } from '@lumacast/stream-model';
import type { RotateHandleSide } from '../source/source-transform';

interface FrameRect { x: number; y: number; width: number; height: number }

export interface SelectionFrame {
  source: StreamSource;
  /** Rect in output pixels. */
  rect: FrameRect;
}

/** The box with the resize and rotate handles, in output pixels. */
export interface SelectionHandles {
  transform: SourceTransform;
  /** The only source in the box, whose outline the box replaces. */
  sourceId: string | null;
  rotateSide: RotateHandleSide;
  canCrop: boolean;
  /** The handles crop without a key held. */
  cropping: boolean;
}

const SELECTION_HANDLES = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
const RESIZE_CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'] as const;

/** Percent-of-output geometry for a rectangle drawn over the canvas. */
export function outputFrameStyle(rect: FrameRect, rotation: number, output: { width: number; height: number }) {
  return {
    left: `${(rect.x / output.width) * 100}%`,
    top: `${(rect.y / output.height) * 100}%`,
    width: `${(rect.width / output.width) * 100}%`,
    height: `${(rect.height / output.height) * 100}%`,
    transform: rotation ? `rotate(${rotation}deg)` : undefined,
    transformOrigin: 'center',
  };
}

/** Percent-of-output geometry for a frame. Pure so it can be tested without DOM. */
export function selectionFrameStyle({ source, rect }: SelectionFrame, output: { width: number; height: number }) {
  return outputFrameStyle(rect, source.kind === 'group' ? 0 : source.transform.rotation ?? 0, output);
}

function handleTitle(handle: string, { canCrop, cropping }: SelectionHandles, modifierLabel: string): string {
  const isCorner = handle.length === 2;
  return (cropping
    ? ['Drag to crop', isCorner && 'Shift: preserve aspect', 'Double-click: show whole picture']
    : ['Drag to resize', !isCorner && 'Shift: preserve aspect', 'Alt: resize from center, no snapping',
      canCrop && `${modifierLabel}: crop`, canCrop && `${modifierLabel} + double-click: reset crop`]
  ).filter(Boolean).join(' · ');
}

export interface SelectionFramesProps {
  frames: SelectionFrame[];
  output: { width: number; height: number };
  /** Null when nothing in the selection can be resized. */
  handles: SelectionHandles | null;
  modifierLabel: string;
}

/** Outlines over the canvas for the selected sources, and one box around them with the resize and rotate handles. */
export function SelectionFrames({ frames, output, handles, modifierLabel }: SelectionFramesProps) {
  const rotation = handles?.transform.rotation ?? 0;
  return <>
    {frames.filter((frame) => frame.source.id !== handles?.sourceId).map((frame) => (
      <div key={frame.source.id} className={`selection-frame ${frame.source.locked ? 'locked' : ''}`} style={selectionFrameStyle(frame, output)} />
    ))}
    {handles && <div className={`selection-frame ${handles.cropping ? 'cropping' : ''}`} data-selection-box="" style={outputFrameStyle(handles.transform, rotation, output)}>
      {!handles.cropping && <span className={`rotate-handle rotate-${handles.rotateSide}`} data-rotate-handle={handles.rotateSide}
        title="Drag to rotate · Shift: 15° steps" />}
      {SELECTION_HANDLES.map((handle, index) => (
        <span key={handle} className={`resize-handle resize-${handle}`} data-resize-handle={handle} title={handleTitle(handle, handles, modifierLabel)}
          // The arrows follow the edge the handle sits on, also when the source is turned.
          style={{ cursor: RESIZE_CURSORS[(((index + Math.round(rotation / 45)) % 4) + 4) % 4] }} />
      ))}
    </div>}
  </>;
}
