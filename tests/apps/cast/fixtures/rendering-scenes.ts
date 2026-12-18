import { LAYER_PREVIEW_SLIDE, type MediaAsset, type Slide, type SlideElement } from '@lumacast/composition';

export function renderingSlide(id = 'slide', overrides: Partial<Slide> = {}): Slide {
  return { ...LAYER_PREVIEW_SLIDE, id, width: 800, height: 450, ...overrides };
}

export function renderingElement(
  id: string,
  type: SlideElement['type'],
  payload: SlideElement['payload'],
  overrides: Partial<SlideElement> = {},
): SlideElement {
  return {
    id, slideId: 'slide', type, payload, x: 10, y: 20, width: 160, height: 90,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '', ...overrides,
  };
}

export function renderingAsset(src: string, type: MediaAsset['type'] = 'image'): MediaAsset {
  return {
    id: src, name: src, src, type, width: null, height: null, duration: null,
    codec: null, order: 0, createdAt: '', updatedAt: '',
  };
}
