import type { Id } from '@lumacast/kernel';
import type { MediaAsset, SlideElementPayload, SlideElementType } from '@lumacast/composition';
import { OUTPUT_FRAME_HEIGHT, OUTPUT_FRAME_WIDTH } from '@lumacast/composition';
import { createId } from '../../utils/create-id';

function newTextPayload(text: string, fontSize: number, alignment: CanvasTextAlign | 'justify', weight: string) {
  return {
    text,
    fontFamily: 'Avenir Next',
    fontSize,
    color: '#FFFFFF',
    alignment,
    verticalAlign: 'middle' as const,
    lineHeight: 1.25,
    caseTransform: 'none' as const,
    weight,
    visible: true,
    locked: false,
    fillEnabled: false,
    fillColor: '#00000000',
    strokeEnabled: false,
    shadowEnabled: false,
  };
}

function newElement<TType extends SlideElementType, TPayload extends SlideElementPayload>(
  containerId: Id,
  type: TType,
  box: { x: number; y: number; width: number; height: number },
  zIndex: number,
  layer: 'background' | 'content' | 'media',
  payload: TPayload,
) {
  const timestamp = new Date().toISOString();
  return {
    id: createId(),
    slideId: containerId,
    type,
    ...box,
    rotation: 0,
    opacity: 1,
    zIndex,
    layer,
    payload,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

// The single text-element initializer (spec §9). Every surface — deck/overlay/
// theme/stage — creates text through here with one set of defaults; per-site
// differences (label, geometry, dynamic z-index, font defaults) are overrides.
export interface TextElementOverrides {
  text?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  layer?: 'background' | 'content' | 'media';
  fontSize?: number;
  alignment?: CanvasTextAlign | 'justify';
  weight?: string;
}

const TEXT_ELEMENT_DEFAULTS = {
  text: 'New Text Element',
  x: 210,
  y: 460,
  width: 1500,
  height: 120,
  zIndex: 20,
  layer: 'content' as const,
  fontSize: 72,
  alignment: 'center' as CanvasTextAlign | 'justify',
  weight: '700',
};

export function createTextElement(containerId: Id, overrides: TextElementOverrides = {}) {
  const config = { ...TEXT_ELEMENT_DEFAULTS, ...overrides };
  return newElement(
    containerId,
    'text',
    { x: config.x, y: config.y, width: config.width, height: config.height },
    config.zIndex,
    config.layer,
    newTextPayload(config.text, config.fontSize, config.alignment, config.weight),
  );
}

export function newShapePayload() {
  return {
    fillColor: '#172026C8',
    borderColor: '#FFFFFF44',
    borderWidth: 3,
    borderRadius: 24,
    visible: true,
    locked: false,
    fillEnabled: true,
    strokeEnabled: true,
    shadowEnabled: false,
  };
}

export function nextOverlayZIndex(elements: { zIndex: number }[], fallback: number): number {
  if (elements.length === 0) return fallback;
  return Math.max(...elements.map((element) => element.zIndex)) + 1;
}

export function newSlideShapeElement(slideId: Id) {
  return newElement(slideId, 'shape', { x: 260, y: 260, width: 1400, height: 560 }, 2, 'background', newShapePayload());
}

export function newSlideMediaElement(slideId: Id, asset: MediaAsset, x: number, y: number) {
  if (asset.type === 'image') {
    return newElement(slideId, 'image', { x, y, width: 640, height: 360 }, 10, 'media', { src: asset.src, mediaAssetId: asset.id });
  }
  if (asset.type === 'video') {
    return newElement(slideId, 'video', { x, y, width: 960, height: 540 }, 10, 'media', { src: asset.src, mediaAssetId: asset.id, autoplay: true, loop: true, muted: false, playbackRate: 1 });
  }
  return createTextElement(slideId, {
    text: `[AUDIO] ${asset.name}`,
    x,
    y,
    width: 800,
    height: 90,
    zIndex: 12,
    fontSize: 42,
    alignment: 'left',
    weight: '600',
  });
}

export function newOverlayElement(
  overlayId: Id,
  type: SlideElementType,
  x: number,
  y: number,
  width: number,
  height: number,
  zIndex: number,
  payload: SlideElementPayload,
) {
  return newElement(overlayId, type, { x, y, width, height }, zIndex, 'content', payload);
}

interface PlacedBox { x: number; y: number }

/**
 * Cascade a new element away from existing ones: starting at the default
 * top-left, step diagonally until no existing element shares that corner, so
 * repeated "Add text" never stacks new elements exactly on top of each other.
 * The result always stays inside the output frame.
 */
export function cascadePlacement(
  existing: readonly PlacedBox[],
  x: number,
  y: number,
  width: number,
  height: number,
  step = 48,
): { x: number; y: number } {
  const maxX = Math.max(0, OUTPUT_FRAME_WIDTH - width);
  const maxY = Math.max(0, OUTPUT_FRAME_HEIGHT - height);
  const occupied = (cx: number, cy: number) => existing.some((box) => Math.abs(box.x - cx) < 1 && Math.abs(box.y - cy) < 1);
  for (let i = 0; i < 64; i += 1) {
    const cx = Math.min(maxX, Math.max(0, x + ((i * step) % (maxX + 1))));
    const cy = maxY > 0 ? (y + i * step) % (maxY + 1) : y;
    if (!occupied(cx, cy)) return { x: cx, y: cy };
  }
  return { x, y };
}
