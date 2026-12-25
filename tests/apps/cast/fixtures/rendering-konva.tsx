import { forwardRef, useImperativeHandle, type ReactNode } from 'react';
import { vi } from 'vitest';

export const nativeCanvas = document.createElement('canvas');
nativeCanvas.width = 1600;
nativeCanvas.height = 900;
export const layerCanvas = {
  ratio: 2,
  getPixelRatio() { return this.ratio; },
  setPixelRatio: vi.fn((ratio: number) => { layerCanvas.ratio = ratio; }),
};
export const mockLayer = {
  getCanvas: () => layerCanvas,
  getNativeCanvasElement: vi.fn(() => nativeCanvas as HTMLCanvasElement | null),
};
const stageDataUrl = vi.fn((_mimeType?: string, _quality?: number) => 'data:image/png;base64,slide');
export const stageControl = {
  mounted: true,
  width: 800,
  height: 450,
  layers: [mockLayer],
  toDataURL: stageDataUrl,
  toCanvas: vi.fn(({ pixelRatio }: { pixelRatio: number }): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(stageControl.width * pixelRatio);
    canvas.height = Math.floor(stageControl.height * pixelRatio);
    Object.defineProperty(canvas, 'toDataURL', { value: stageDataUrl });
    return canvas;
  }),
  getLayers() { return this.layers; },
  batchDraw: vi.fn(),
  draw: vi.fn(),
  /** What its images show, for a test that puts videos on it. */
  images: [] as HTMLVideoElement[],
  find() { return this.images.map((image) => ({ image: () => image })); },
};

interface StageProps {
  children?: ReactNode; width?: number; height?: number; className?: string; listening?: boolean;
}
export const Stage = forwardRef<typeof stageControl, StageProps>(function Stage({ children, width, height, className }, ref) {
  stageControl.width = width ?? 800;
  stageControl.height = height ?? 450;
  useImperativeHandle(ref, () => stageControl.mounted ? stageControl : null as unknown as typeof stageControl, []);
  return <div data-testid="konva-stage" data-width={width} data-height={height} className={className}>{children}</div>;
});
export function Layer({ children }: { children?: ReactNode }) { return <div>{children}</div>; }

interface KonvaEvent {
  evt: Event;
  cancelBubble: boolean;
}
interface GroupProps {
  children?: ReactNode; x?: number; y?: number; width?: number; height?: number; rotation?: number;
  opacity?: number; scaleX?: number; scaleY?: number; offsetX?: number; offsetY?: number;
  listening?: boolean; draggable?: boolean; name?: string;
  onClick?: (event: KonvaEvent) => void; onTap?: (event: KonvaEvent) => void;
  onDblClick?: (event: KonvaEvent) => void; onDblTap?: (event: KonvaEvent) => void;
  onContextMenu?: (event: KonvaEvent) => void;
  onDragStart?: (event: KonvaEvent) => void; onDragMove?: () => void; onDragEnd?: () => void;
  onTransform?: () => void; onTransformEnd?: () => void;
}
export const Group = forwardRef<HTMLDivElement, GroupProps>(function Group(props, ref) {
  const event = (handler?: (value: KonvaEvent) => void) => (e: { nativeEvent: Event }) => handler?.({ evt: e.nativeEvent, cancelBubble: false });
  return <div ref={ref} data-group={props.name ?? ''} data-x={props.x} data-scale-x={props.scaleX}
    data-listening={String(props.listening)} data-draggable={String(props.draggable)}
    onClick={event(props.onClick)} onDoubleClick={event(props.onDblClick)} onContextMenu={event(props.onContextMenu)}
    onDragStart={event(props.onDragStart)} onDrag={props.onDragMove} onDragEnd={props.onDragEnd}>{props.children}</div>;
});

export function resetKonva() {
  stageControl.mounted = true;
  stageControl.layers = [mockLayer];
  stageControl.toDataURL.mockReset().mockReturnValue('data:image/png;base64,slide');
  stageControl.toCanvas.mockClear();
  stageControl.batchDraw.mockClear();
  stageControl.draw.mockClear();
  stageControl.images = [];
  mockLayer.getNativeCanvasElement.mockReset().mockReturnValue(nativeCanvas);
  layerCanvas.ratio = 2;
  layerCanvas.setPixelRatio.mockClear();
}
