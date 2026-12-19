import type { Id } from '@lumacast/kernel';
import type { Slide, SlideBackground, SlideBackgroundFit } from '../domain/slides';
import type { SlideElement } from '../domain/slide-elements';
import type { VisualPayloadState } from '../element-payload';
import type { BindingOverride } from '../binding-values';

export type SceneSurface = 'deck-editor' | 'show' | 'list' | 'monitor' | 'stage' | 'ndi-show' | 'ndi-stage';
export type SceneSourcePolicy = 'draft' | 'persisted' | 'live';

export type ResolvedMediaState =
  | { status: 'empty' }
  | { status: 'loading' }
  | { status: 'broken' }
  | { status: 'loaded'; resource: HTMLImageElement | HTMLVideoElement };

export interface RenderNode {
  id: Id;
  element: SlideElement;
  visual: VisualPayloadState;
  isVideo: boolean;
  proxyMediaKey?: string | null;
  bindingOverride?: BindingOverride;
  /**
   * Group elements carry their children as fully-resolved `RenderNode`s
   * (recursive — a nested group's own children are resolved the same way),
   * built by `buildRenderScene`'s `toRenderNode` so nested media gets the
   * same proxy-media resolution as a top-level node. Absent for every other
   * element kind.
   */
  children?: RenderNode[];
}

export type RenderSceneBackground =
  | Exclude<SlideBackground, { type: 'image' | 'video' }>
  | ({ type: 'image'; mediaAssetId: Id | null; src: string; fit: SlideBackgroundFit; proxyMediaKey?: string | null })
  | ({ type: 'video'; mediaAssetId: Id | null; src: string; fit: SlideBackgroundFit; proxyMediaKey?: string | null });

export type RenderSceneSlide = Omit<Slide, 'background'> & {
  background?: RenderSceneBackground | null;
};

export interface RenderScene {
  slide: RenderSceneSlide;
  width: number;
  height: number;
  nodes: RenderNode[];
}

export interface GuideLine {
  points: [number, number, number, number];
  orientation: 'horizontal' | 'vertical';
}
