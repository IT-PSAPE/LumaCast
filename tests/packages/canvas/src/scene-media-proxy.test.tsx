import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LAYER_VIDEO_NODE_ID } from '@lumacast/composition';
import type { RenderNode, ResolvedMediaState, SceneSurface, SlideBackgroundFit, VisualPayloadState } from '@lumacast/composition';
import { SceneNodeMedia } from '../../../../packages/canvas/src/scene-node-media';
import { SceneSlideBackgroundMedia } from '../../../../packages/canvas/src/scene-slide-background-media';

let lastImageProps: Record<string, unknown> | null = null;
let lastRectProps: Record<string, unknown> | null = null;

const imageStates = new Map<string, ResolvedMediaState>();
const videoStates = new Map<string, ResolvedMediaState>();

vi.mock('react-konva', () => ({
  Group: ({ children }: { children?: React.ReactNode }) => <>{children ?? null}</>,
  Image: (props: Record<string, unknown>) => {
    lastImageProps = props;
    return null;
  },
  Line: () => null,
  Rect: (props: Record<string, unknown>) => {
    lastRectProps = props;
    return null;
  },
  Text: () => null,
}));

const useKImageMock = vi.fn((src: string | null) => src ? (imageStates.get(src) ?? { status: 'loading' }) : { status: 'empty' });
const useKVideoMock = vi.fn((src: string | null, _options: { autoplay: boolean }, _layerOwned: boolean) => src ? (videoStates.get(src) ?? { status: 'loading' }) : { status: 'empty' });

vi.mock('../../../../packages/canvas/src/use-k-image', () => ({
  useKImage: (src: string | null) => useKImageMock(src),
}));

vi.mock('../../../../packages/canvas/src/use-k-video', () => ({
  useKVideo: (src: string | null, options: { autoplay: boolean }, layerOwned: boolean) => useKVideoMock(src, options, layerOwned),
}));

const VISUAL: VisualPayloadState = {
  visible: true,
  locked: false,
  flipX: false,
  flipY: false,
  fillEnabled: false,
  fillColor: 'transparent',
  strokeEnabled: false,
  strokeColor: '#000000',
  strokeWidth: 0,
  strokePosition: 'inside',
  borderRadius: 0,
  shadowEnabled: false,
  shadowColor: '#000000',
  shadowBlur: 0,
  shadowOffsetX: 0,
  shadowOffsetY: 0,
};

function imageNode(src: string, proxyMediaKey: string | null = null): RenderNode {
  return {
    id: 'node-1',
    element: {
      id: 'element-1',
      slideId: 'slide-1',
      type: 'image',
      x: 0,
      y: 0,
      width: 320,
      height: 180,
      rotation: 0,
      opacity: 1,
      zIndex: 0,
      layer: 'content',
      createdAt: '2026-08-21T00:00:00.000Z',
      updatedAt: '2026-08-21T00:00:00.000Z',
      payload: { src },
    },
    visual: VISUAL,
    isVideo: false,
    proxyMediaKey,
  };
}

function videoNode(src: string, proxyMediaKey: string | null = null): RenderNode {
  return {
    ...imageNode(src, proxyMediaKey),
    isVideo: true,
    element: {
      ...imageNode(src, proxyMediaKey).element,
      type: 'video',
      payload: { src, autoplay: false, loop: false, muted: true, playbackRate: 1 },
    },
  };
}

function loadedImage(width = 1920, height = 1080): HTMLImageElement {
  const image = document.createElement('img');
  Object.defineProperty(image, 'naturalWidth', { configurable: true, value: width });
  Object.defineProperty(image, 'naturalHeight', { configurable: true, value: height });
  return image;
}

function loadedVideo(width = 1920, height = 1080): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
  return video;
}

describe('scene media proxy rendering', () => {
  afterEach(() => {
    cleanup();
    imageStates.clear();
    videoStates.clear();
    useKImageMock.mockClear();
    useKVideoMock.mockClear();
    lastImageProps = null;
    lastRectProps = null;
  });

  it('renders an image derivative first and swaps to the full image once loaded', () => {
    const proxy = loadedImage();
    const full = loadedImage();
    imageStates.set('asset://full.png', { status: 'loading' });
    imageStates.set('asset://thumb.png', { status: 'loaded', resource: proxy });

    const node = imageNode('asset://full.png', 'asset://thumb.png');
    const view = render(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);

    expect(lastImageProps?.image).toBe(proxy);

    imageStates.set('asset://full.png', { status: 'loaded', resource: full });
    view.rerender(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);

    expect(lastImageProps?.image).toBe(full);
  });

  it('applies the same normalized crop to a derivative and full source at their own resolutions', () => {
    const proxy = loadedImage(1000, 500);
    const full = loadedImage(1920, 1080);
    imageStates.set('asset://full.png', { status: 'loading' });
    imageStates.set('asset://thumb.png', { status: 'loaded', resource: proxy });

    const node = imageNode('asset://full.png', 'asset://thumb.png');
    node.element.payload = { ...(node.element.payload as object), fit: 'fill', crop: { x: 0.25, y: 0.2, width: 0.5, height: 0.5 } } as typeof node.element.payload;
    const view = render(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);
    expect(lastImageProps?.image).toBe(proxy);
    expect(lastImageProps?.crop).toEqual({ x: 250, y: 100, width: 500, height: 250 });

    imageStates.set('asset://full.png', { status: 'loaded', resource: full });
    view.rerender(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);
    expect(lastImageProps?.image).toBe(full);
    expect(lastImageProps?.crop).toEqual({ x: 480, y: 216, width: 960, height: 540 });
  });

  it('renders a video derivative image until the video element is ready', () => {
    const proxy = loadedImage();
    const fullVideo = loadedVideo();
    videoStates.set('asset://clip.mp4', { status: 'loading' });
    imageStates.set('asset://clip-thumb.png', { status: 'loaded', resource: proxy });

    const node = videoNode('asset://clip.mp4', 'asset://clip-thumb.png');
    const view = render(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);

    expect(lastImageProps?.image).toBe(proxy);

    videoStates.set('asset://clip.mp4', { status: 'loaded', resource: fullVideo });
    view.rerender(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);

    expect(lastImageProps?.image).toBe(fullVideo);
  });

  it('contains portrait video and its derivative inside a landscape video node', () => {
    const proxy = loadedImage(1080, 1920);
    const fullVideo = loadedVideo(1080, 1920);
    videoStates.set('asset://clip.mp4', { status: 'loading' });
    imageStates.set('asset://clip-thumb.png', { status: 'loaded', resource: proxy });

    const node = videoNode('asset://clip.mp4', 'asset://clip-thumb.png');
    const view = render(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);

    expect(lastImageProps).toMatchObject({ x: 109.375, y: 0, width: 101.25, height: 180 });
    expect(lastImageProps?.crop).toBeUndefined();

    videoStates.set('asset://clip.mp4', { status: 'loaded', resource: fullVideo });
    view.rerender(<SceneNodeMedia node={node} surface={'show' satisfies SceneSurface} />);

    expect(lastImageProps).toMatchObject({ x: 109.375, y: 0, width: 101.25, height: 180 });
    expect(lastImageProps?.crop).toBeUndefined();
  });

  it('renders a background derivative first and swaps to the full background image once loaded', () => {
    const proxy = loadedImage();
    const full = loadedImage();
    imageStates.set('asset://background-full.png', { status: 'loading' });
    imageStates.set('asset://background-thumb.png', { status: 'loaded', resource: proxy });

    const view = render(
      <SceneSlideBackgroundMedia
        kind="image"
        src="asset://background-full.png"
        proxySrc="asset://background-thumb.png"
        fit={'cover' satisfies SlideBackgroundFit}
        width={1920}
        height={1080}
        surface={'show' satisfies SceneSurface}
      />,
    );

    expect(lastImageProps?.image).toBe(proxy);

    imageStates.set('asset://background-full.png', { status: 'loaded', resource: full });
    view.rerender(
      <SceneSlideBackgroundMedia
        kind="image"
        src="asset://background-full.png"
        proxySrc="asset://background-thumb.png"
        fit={'cover' satisfies SlideBackgroundFit}
        width={1920}
        height={1080}
        surface={'show' satisfies SceneSurface}
      />,
    );

    expect(lastImageProps?.image).toBe(full);
    expect(lastRectProps).toBeNull();
  });

  it('always contains portrait video backgrounds even when legacy data requests cover', () => {
    const portrait = loadedVideo(1080, 1920);
    videoStates.set('asset://background.mp4', { status: 'loaded', resource: portrait });

    render(
      <SceneSlideBackgroundMedia
        kind="video"
        src="asset://background.mp4"
        fit={'cover' satisfies SlideBackgroundFit}
        width={1920}
        height={1080}
        surface={'show' satisfies SceneSurface}
      />,
    );

    expect(lastImageProps).toMatchObject({ x: 656.25, y: 0, width: 607.5, height: 1080 });
    expect(lastImageProps?.crop).toBeUndefined();
  });

  it('reports a broken video only once its fallback is unavailable', () => {
    const onUnavailable = vi.fn();
    const node = videoNode('asset://broken.mp4', 'asset://thumb.png');
    videoStates.set('asset://broken.mp4', { status: 'broken' });
    const view = render(<SceneNodeMedia node={node} onUnavailable={onUnavailable} />);

    expect(onUnavailable).not.toHaveBeenCalled();
    imageStates.set('asset://thumb.png', { status: 'broken' });
    view.rerender(<SceneNodeMedia node={node} onUnavailable={onUnavailable} />);
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(node.id);
  });

  it('settles an unavailable video background and can suppress autoplay for a still frame', () => {
    const onUnavailable = vi.fn();
    videoStates.set('asset://broken.mp4', { status: 'broken' });
    render(<SceneSlideBackgroundMedia
      kind="video"
      src="asset://broken.mp4"
      fit="contain"
      width={1920}
      height={1080}
      surface="monitor"
      onUnavailable={onUnavailable}
      videoAutoplay={false}
    />);
    expect(onUnavailable).toHaveBeenCalledOnce();
    expect(useKVideoMock).toHaveBeenCalledWith('asset://broken.mp4', expect.objectContaining({ autoplay: false }), false);
  });

  it('uses a detached nonplaying decoder for a still capture of a retained layer', () => {
    const src = 'asset://layer.mp4';
    const node = videoNode(src);
    node.element.id = LAYER_VIDEO_NODE_ID;
    render(<SceneNodeMedia node={node} surface="monitor" videoAutoplay={false} />);

    expect(useKVideoMock).toHaveBeenCalledWith(src, expect.objectContaining({ autoplay: false }), false);
  });

  it('never requests the full source image or video on list surfaces', () => {
    const proxy = loadedImage();
    imageStates.set('asset://thumb.png', { status: 'loaded', resource: proxy });
    imageStates.set('asset://background-thumb.png', { status: 'loaded', resource: proxy });

    render(<SceneNodeMedia node={imageNode('asset://full-image.png', 'asset://thumb.png')} surface={'list' satisfies SceneSurface} />);
    render(<SceneNodeMedia node={videoNode('asset://clip.mp4', 'asset://thumb.png')} surface={'list' satisfies SceneSurface} />);
    render(
      <SceneSlideBackgroundMedia
        kind="video"
        src="asset://background-full.mp4"
        proxySrc="asset://background-thumb.png"
        ownerId="slide-1"
        fit={'cover' satisfies SlideBackgroundFit}
        width={1920}
        height={1080}
        surface={'list' satisfies SceneSurface}
      />,
    );

    expect(useKImageMock).not.toHaveBeenCalledWith('asset://full-image.png');
    expect(useKVideoMock.mock.calls.map(([src]) => src)).not.toContain('asset://clip.mp4');
    expect(useKVideoMock.mock.calls.map(([src]) => src)).not.toContain('asset://background-full.mp4');
    expect(useKImageMock).not.toHaveBeenCalledWith('asset://background-full.mp4');
    expect(lastImageProps?.image).toBe(proxy);
  });
});
