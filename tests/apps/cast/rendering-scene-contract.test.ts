import { describe, expect, it } from 'vitest';
import { LAYER_PREVIEW_SLIDE, LAYER_VIDEO_NODE_ID, type Overlay } from '@lumacast/composition';
import { buildLayeredRenderScene, buildOverlayRenderNodeId, buildRenderScene, buildThumbnailScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { collectSceneVideoSessions } from '../../../apps/cast/renderer/rendering/scene-video-sessions';
import { getCaptureSurface, setCaptureSurface } from '../../../apps/cast/renderer/rendering/capture-surface-registry';
import { renderingAsset, renderingElement, renderingSlide } from './fixtures/rendering-scenes';

describe('render scene projection', () => {
  it('orders layers, resolves nested media and backgrounds, and retains the first input metadata', () => {
    const slide = renderingSlide('slide', { background: { type: 'video', src: 'bg', mediaAssetId: null, fit: 'cover' } });
    const image = renderingElement('image', 'image', { src: 'photo', flipX: true }, { zIndex: 2 });
    const video = renderingElement('video', 'video', { src: 'clip', autoplay: true, loop: false });
    const nested = renderingElement('nested', 'group', { children: [image, video] });
    const group = renderingElement('group', 'group', { children: [nested] }, { layer: 'background' });
    const bindingOverride = { timerReadings: {} };
    const scene = buildRenderScene(slide, [
      { element: image, nodeId: 'first', bindingOverride },
      { element: group }, { element: image, nodeId: 'ignored' },
    ], { proxyMediaBySource: new Map([['bg', 'bg-proxy'], ['photo', 'photo-proxy'], ['clip', 'clip-proxy']]) });
    expect(scene.width).toBe(800);
    expect(scene.slide.background).toMatchObject({ src: 'bg', proxyMediaKey: 'bg-proxy' });
    expect(scene.nodes.map((node) => node.id)).toEqual(['group', 'first', 'first']);
    expect(scene.nodes[1]).toMatchObject({ bindingOverride, proxyMediaKey: 'photo-proxy', visual: { flipX: true } });
    expect(scene.nodes[0]?.children?.[0]?.children).toMatchObject([
      { id: 'image', proxyMediaKey: 'photo-proxy' },
      { id: 'video', isVideo: true, proxyMediaKey: 'clip-proxy' },
    ]);
  });

  it('handles absent and partial frames, missing proxies and invalid dimensions', () => {
    expect(buildRenderScene(null, []).slide.id).toBe(LAYER_PREVIEW_SLIDE.id);
    const scene = buildRenderScene({ id: 'frame', width: -5, height: 0,
      background: { type: 'image', src: 'missing', mediaAssetId: null, fit: 'contain' } }, [], {
      proxyMediaBySource: () => undefined,
    });
    expect(scene).toMatchObject({ width: 1, height: 1080, slide: { id: 'frame', background: { proxyMediaKey: null } } });
    const color = { type: 'color', color: '#abc' } as const;
    expect(buildThumbnailScene(renderingSlide('s', { background: color }), []).slide.background).toEqual(color);
    expect(buildRenderScene({ width: 30, height: 40 }, []).slide.background).toBeNull();
  });

  it('composes playback layers and separately identifies repeated overlay instances', () => {
    const element = renderingElement('content', 'image', { src: 'photo' }, { layer: 'background' });
    const overlay: Overlay = { id: 'overlay', slideId: 'os', name: 'Overlay', enabled: true,
      order: 0, elements: [renderingElement('label', 'text', { text: 'Hello', fontFamily: 'Arial', fontSize: 20, color: 'white', alignment: 'center' }, { opacity: 0.8 })],
      animation: { kind: 'none', durationMs: 0 }, createdAt: '', updatedAt: '' };
    const scene = buildLayeredRenderScene({
      slide: renderingSlide(), contentElements: [element], videoAsset: renderingAsset('movie', 'video'),
      videoPlayback: { autoplay: false, playbackRate: 2 }, mediaAsset: renderingAsset('still'),
      overlays: [
        { overlay, opacityMultiplier: 0, stackOrder: 0, startedAt: 0 },
        { overlay, opacityMultiplier: 0.5, stackOrder: 2, startedAt: 0 },
        { overlay, opacityMultiplier: 1, stackOrder: 3, startedAt: 0 },
      ], includeContent: true, timerReadings: {},
    });
    expect(scene.nodes.map((node) => node.id)).toEqual([
      LAYER_VIDEO_NODE_ID, '__layer_media', 'content', buildOverlayRenderNodeId('overlay', 2, 'label'), buildOverlayRenderNodeId('overlay', 3, 'label'),
    ]);
    expect(scene.nodes[0]?.element.payload).toMatchObject({ src: 'movie', autoplay: false, playbackRate: 2 });
    expect(scene.nodes[2]?.element.layer).toBe('content');
    expect(scene.nodes[3]).toMatchObject({ element: { opacity: 0.4, zIndex: 12000 }, bindingOverride: { timerReadings: {} } });
    expect(buildLayeredRenderScene({ slide: null, contentElements: [element], videoAsset: null, mediaAsset: null,
      overlays: [], includeContent: false, timerReadings: {} }).nodes).toEqual([]);
  });

  it('matches visible authored video occurrences across groups and excludes layer-owned media', () => {
    const clip = (id: string, extra = {}) => renderingElement(id, 'video', {
      src: 'same', autoplay: true, loop: false, playbackRate: 1.5, ...extra,
    });
    const group = renderingElement('group', 'group', { children: [clip('second'), clip('hidden', { visible: false })] });
    const scene = buildRenderScene(renderingSlide('slide', { background: { type: 'video', src: 'back', mediaAssetId: null, fit: 'cover' } }),
      [clip('first'), group, clip('foreign')].map((element) => element.id === 'foreign' ? { ...element, slideId: 'overlay' } : element));
    expect(collectSceneVideoSessions(scene).map(({ key, src, node, autoplay, playbackRate }) => ({
      key, src, node: node?.id ?? null, autoplay, playbackRate,
    }))).toEqual([
      { key: '["background","back"]', src: 'back', node: null, autoplay: true, playbackRate: 1 },
      { key: '["element","same",0]', src: 'same', node: 'first', autoplay: true, playbackRate: 1.5 },
      { key: '["element","same",1]', src: 'same', node: 'second', autoplay: true, playbackRate: 1.5 },
    ]);
    expect(collectSceneVideoSessions(buildRenderScene(null, [clip('preview')]))).toEqual([]);
    expect(collectSceneVideoSessions(buildRenderScene(renderingSlide(), [clip('empty', { src: '' })]))).toEqual([]);
  });

  it('publishes and clears independent capture surfaces', () => {
    const canvas = {} as HTMLCanvasElement;
    expect(getCaptureSurface('program')).toBeNull();
    setCaptureSurface('program', canvas);
    expect(getCaptureSurface('program')).toBe(canvas);
    setCaptureSurface('program', null);
    expect(getCaptureSurface('program')).toBeNull();
  });
});
