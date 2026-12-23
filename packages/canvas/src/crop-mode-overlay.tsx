import { useCallback, type RefObject } from 'react';
import type Konva from 'konva';
import type { Context } from 'konva/lib/Context';
import { Rect, Shape } from 'react-konva';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import { CROP_FRAME_NAME, type useSceneStageCropMode } from './use-scene-stage-crop-mode';
import { findElementMedia, readSourceDrawRect } from './use-scene-stage-media-crop';

const CUT_OFF_OPACITY = 0.35;

type PanHandlers = Pick<ReturnType<typeof useSceneStageCropMode>, 'handlePanPress' | 'handlePanStart' | 'handlePanMove' | 'handlePanEnd'>;

interface CropModeOverlayProps extends PanHandlers {
  element: SlideElement;
  nodeRefs: RefObject<Map<Id, Konva.Group>>;
}

/** The part of a picture outside its frame, dimmed, and the area inside the frame that moves the picture. */
export function CropModeOverlay({ element, nodeRefs, handlePanPress, handlePanStart, handlePanMove, handlePanEnd }: CropModeOverlayProps) {
  // Reads the element's own node, which a gesture changes before React renders the step.
  const drawCutOff = useCallback((context: Context) => {
    const node = nodeRefs.current.get(element.id);
    const media = findElementMedia(node);
    const source = readSourceDrawRect(media);
    const picture = media?.image();
    if (!node || !source || !picture) return;
    const [a, b, c, d, e, f] = node.getTransform().getMatrix() as [number, number, number, number, number, number];
    context.transform(a, b, c, d, e, f);
    context.beginPath();
    context.rect(source.x, source.y, source.width, source.height);
    context.rect(0, 0, node.width(), node.height());
    context.clip('evenodd');
    context.drawImage(picture, source.x, source.y, source.width, source.height);
  }, [element.id, nodeRefs]);

  return (
    <>
      <Shape sceneFunc={drawCutOff} opacity={CUT_OFF_OPACITY} listening={false} />
      <Rect
        name={CROP_FRAME_NAME}
        x={element.x}
        y={element.y}
        width={element.width}
        height={element.height}
        rotation={element.rotation}
        fill="transparent"
        draggable
        dragBoundFunc={holdStill}
        onMouseDown={handlePanPress}
        onTouchStart={handlePanPress}
        onDragStart={handlePanStart}
        onDragMove={handlePanMove}
        onDragEnd={handlePanEnd}
      />
    </>
  );
}

/** Konva would drag the frame along with the pointer. */
function holdStill(this: Konva.Node) {
  return this.getAbsolutePosition();
}
