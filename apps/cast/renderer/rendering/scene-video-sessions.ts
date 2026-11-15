import { isSceneNodeVisible, LAYER_PREVIEW_SLIDE, type RenderNode, type RenderScene, type VideoElementPayload } from '@lumacast/composition';
import { authoredVideoOptions, BACKGROUND_VIDEO_OPTIONS } from '@lumacast/canvas';

export interface SceneVideoSession {
  key: string;
  node: RenderNode | null;
  src: string;
  autoplay: boolean;
  loop: boolean;
  muted: boolean;
  playbackRate: number;
}

/** Match visible occurrences of the same original source in back-to-front order. */
export function collectSceneVideoSessions(scene: RenderScene): SceneVideoSession[] {
  if (scene.slide.id === LAYER_PREVIEW_SLIDE.id) return [];
  const sessions: SceneVideoSession[] = [];
  const occurrences = new Map<string, number>();

  const background = scene.slide.background;
  if (background?.type === 'video' && background.src) {
    sessions.push({
      key: JSON.stringify(['background', background.src]),
      node: null, src: background.src, ...BACKGROUND_VIDEO_OPTIONS,
    });
  }

  function visit(node: RenderNode) {
    if (!isSceneNodeVisible(node)) return;
    if (node.element.type === 'video') {
      const payload = node.element.payload as VideoElementPayload;
      const { src } = payload;
      if (!src) return;
      const occurrence = occurrences.get(src) ?? 0;
      occurrences.set(src, occurrence + 1);
      sessions.push({ key: JSON.stringify(['element', src, occurrence]), node, src, ...authoredVideoOptions(payload) });
    }
    node.children?.forEach(visit);
  }

  for (const node of scene.nodes) {
    // Layer media and overlays carry their own owners and playback lifecycles.
    if (node.element.slideId === scene.slide.id) visit(node);
  }
  return sessions;
}
