import type { StreamSource } from '@lumacast/stream-model';

export interface SelectionFrame {
  source: StreamSource;
  /** Rect in output pixels. */
  rect: { x: number; y: number; width: number; height: number };
}

const SELECTION_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;

/** Percent-of-output geometry for a frame. Pure so it can be tested without DOM. */
export function selectionFrameStyle(frame: SelectionFrame, output: { width: number; height: number }) {
  const { source, rect } = frame;
  return {
    left: `${(rect.x / output.width) * 100}%`,
    top: `${(rect.y / output.height) * 100}%`,
    width: `${(rect.width / output.width) * 100}%`,
    height: `${(rect.height / output.height) * 100}%`,
    transform: source.kind === 'group' ? undefined : `rotate(${source.transform.rotation ?? 0}deg)`,
    transformOrigin: 'center',
  };
}

export interface SelectionFramesProps {
  frames: SelectionFrame[];
  output: { width: number; height: number };
  /** Resize handles show only on the primary selection, and only when resizing is allowed. */
  canResize: boolean;
  primarySourceId: string | null;
  modifierLabel: string;
}

/** Outline (and resize handles) drawn over the canvas for the selected sources. */
export function SelectionFrames({ frames, output, canResize, primarySourceId, modifierLabel }: SelectionFramesProps) {
  const handleTitle = `Drag to resize · Shift: preserve aspect · ${modifierLabel}: crop · ${modifierLabel} + double-click: reset crop · Alt: ignore snapping`;
  return <>
    {frames.map((frame) => <div key={frame.source.id} className={`selection-frame ${frame.source.locked ? 'locked' : ''}`} style={selectionFrameStyle(frame, output)}>
      {canResize && frame.source.id === primarySourceId && SELECTION_HANDLES.map((handle) => (
        <span key={handle} className={`resize-handle resize-${handle}`} data-resize-handle={handle} title={handleTitle} />
      ))}
    </div>)}
  </>;
}
