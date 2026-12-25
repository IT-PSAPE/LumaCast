import { readMediaFit, type RenderNode, type RenderScene, type VideoElementPayload } from '@lumacast/composition';

// A video costs a decoder, and frames of what is on air. These draw a still
// without opening one: a picture stands in for each video of a scene.

/** A picture for a video, `null` to leave it out, or `undefined` to open it. */
export type VideoPicture = (src: string) => string | null | undefined;

const FRAME_WIDTH = 1280;

/** What a player that is already open shows now. */
export function frameOf(video: HTMLVideoElement | null): string | null {
  if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(FRAME_WIDTH, video.videoWidth);
  canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.9);
}

function withPicture(node: RenderNode, pictureOf: VideoPicture): RenderNode {
  if (node.children) return { ...node, children: node.children.map((child) => withPicture(child, pictureOf)) };
  if (node.element.type !== 'video') return node;
  const { autoplay: _autoplay, loop: _loop, muted: _muted, playbackRate: _playbackRate, ...payload } = node.element.payload as VideoElementPayload;
  const picture = payload.src ? pictureOf(payload.src) : undefined;
  if (picture === undefined) return node;
  return {
    ...node, isVideo: false, proxyMediaKey: null,
    element: { ...node.element, type: 'image', payload: { ...payload, src: picture ?? '', mediaAssetId: null, fit: readMediaFit('video', node.element.payload as VideoElementPayload) } },
  };
}

export function withVideoPictures(scene: RenderScene, pictureOf: VideoPicture): RenderScene {
  const { background } = scene.slide;
  const picture = background?.type === 'video' && background.src ? pictureOf(background.src) : undefined;
  return {
    ...scene,
    // A video background is always shown whole.
    slide: picture === undefined ? scene.slide : { ...scene.slide, background: picture === null ? null : { type: 'image', src: picture, mediaAssetId: null, fit: 'contain' } },
    nodes: scene.nodes.map((node) => withPicture(node, pictureOf)),
  };
}
