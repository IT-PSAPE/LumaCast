// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Konva from 'konva';
import type { RenderScene } from '@lumacast/composition';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { SlideRenderHost } from '../../../apps/cast/renderer/rendering/slide-render-host';
import { withVideoPictures } from '../../../apps/cast/renderer/rendering/video-pictures';
import { renderSlideToImage, renderToImage, SlideRenderError } from '../../../apps/cast/renderer/rendering/slide-render';
import { renderingElement, renderingSlide } from './fixtures/rendering-scenes';
import { resetKonva, stageControl, mockLayer, nativeCanvas } from './fixtures/rendering-konva';

const fixture = vi.hoisted(() => ({ scenes: new Map<string, RenderScene>(), calls: [] as string[], failing: new Set<string>() }));
vi.mock('react-konva', async () => import('./fixtures/rendering-konva'));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useThumbnailScene: () => (id: string, policy: string) => {
    fixture.calls.push(policy);
    if (fixture.failing.has(id)) throw new Error('Invalid slide content');
    return fixture.scenes.get(id) ?? null;
  },
}));
vi.mock('@lumacast/canvas', async () => {
  const { createElement } = await import('react');
  const renderNode = (node: RenderScene['nodes'][number], options: { onMediaLoad: (id: string) => void; onMediaUnavailable: (id: string) => void }): ReturnType<typeof createElement> => {
    const children = node.children?.map((child) => renderNode(child, options));
    if (node.element.type !== 'image' && node.element.type !== 'video') return createElement('span', { key: node.id }, children);
    return createElement('span', { key: node.id },
      createElement('button', { onClick: () => options.onMediaLoad(node.id) }, 'load ' + node.id),
      createElement('button', { onClick: () => options.onMediaUnavailable(node.id) }, 'fail ' + node.id));
  };
  return {
    useFontAvailabilityEpoch: () => 0,
    renderSceneNodeContent: (node: RenderScene['nodes'][number], _surface: string, options: Parameters<typeof renderNode>[1]) => renderNode(node, options),
    SceneSlideBackground: ({ background, onMediaLoad, onMediaUnavailable }: {
      background: RenderScene['slide']['background']; onMediaLoad: () => void; onMediaUnavailable: () => void;
    }) => background?.type === 'image' || background?.type === 'video'
      ? createElement('span', null,
        createElement('button', { onClick: onMediaLoad }, 'load background'),
        createElement('button', { onClick: onMediaUnavailable }, 'fail background'))
      : null,
  };
});

function resultOf(promise: Promise<unknown>) {
  return promise.then((value) => ({ value }), (error: unknown) => ({ error }));
}
async function advanceFrames(count = 3) {
  for (let frame = 0; frame < count; frame += 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(16); });
  }
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  resetKonva();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((mimeType, quality) => stageControl.toDataURL(mimeType, quality));
  fixture.scenes.clear();
  fixture.calls = [];
  fixture.failing.clear();
  fixture.scenes.set('plain', buildRenderScene(renderingSlide('plain'), []));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('offscreen slide rendering', () => {
  it('queues jobs, waits for nested media and background, and captures in FIFO order', async () => {
    const group = renderingElement('group', 'group', { children: [
      renderingElement('nested', 'group', { children: [renderingElement('clip', 'video', { src: 'clip', autoplay: true, loop: true })] }),
    ] });
    fixture.scenes.set('media', buildRenderScene(renderingSlide('media', {
      background: { type: 'image', src: 'bg', mediaAssetId: null, fit: 'cover' },
    }), [group]));
    const view = render(<SlideRenderHost />);
    let first!: ReturnType<typeof resultOf>;
    let second!: ReturnType<typeof resultOf>;
    act(() => {
      first = resultOf(renderSlideToImage('media', { width: 400, format: 'jpeg', quality: 0.7 }));
      second = resultOf(renderSlideToImage('plain', { width: 200, height: 99 }));
    });
    await advanceFrames();
    expect(stageControl.toDataURL).not.toHaveBeenCalled();
    view.getByText('load background').click();
    await advanceFrames(1);
    expect(stageControl.toDataURL).not.toHaveBeenCalled();
    view.getByText('fail clip').click();
    await advanceFrames(4);
    expect(await first).toEqual({ value: { slideId: 'media', width: 400, height: 225, format: 'jpeg', dataUrl: 'data:image/png;base64,slide' } });
    expect(stageControl.toCanvas).toHaveBeenNthCalledWith(1, { pixelRatio: 1 });
    expect(stageControl.toDataURL).toHaveBeenNthCalledWith(1, 'image/jpeg', 0.7);
    await advanceFrames(3);
    expect(await second).toEqual({ value: { slideId: 'plain', width: 200, height: 99, format: 'png', dataUrl: 'data:image/png;base64,slide' } });
    expect(fixture.calls).toEqual(['show', 'show']);
  });

  it('rejects missing hosts and slides, times out unresolved media, and advances to a healthy job', async () => {
    expect(await resultOf(renderSlideToImage('plain'))).toEqual({ error: expect.objectContaining({ code: 'not-mounted' }) });
    fixture.scenes.set('blocked', buildRenderScene(renderingSlide('blocked', {
      background: { type: 'video', src: 'never', mediaAssetId: null, fit: 'cover' },
    }), []));
    render(<SlideRenderHost />);
    let missing!: ReturnType<typeof resultOf>;
    let timeout!: ReturnType<typeof resultOf>;
    let next!: ReturnType<typeof resultOf>;
    act(() => {
      missing = resultOf(renderSlideToImage('absent'));
      timeout = resultOf(renderSlideToImage('blocked', { timeoutMs: 30 }));
      next = resultOf(renderSlideToImage('plain'));
    });
    await advanceFrames(5);
    expect(await missing).toEqual({ error: expect.objectContaining({ code: 'not-found' }) });
    expect(await timeout).toEqual({ error: expect.objectContaining({ code: 'timeout' }) });
    expect(await next).toEqual({ value: expect.objectContaining({ slideId: 'plain' }) });
  });

  it('draws a scene it is given, with its videos where they should stand', async () => {
    const video = document.createElement('video');
    video.setAttribute('src', 'clip');
    Object.defineProperty(video, 'duration', { value: 10 });
    const times: number[] = [];
    Object.defineProperty(video, 'currentTime', { get: () => times.at(-1) ?? 0, set: (time: number) => { times.push(time); } });
    stageControl.images = [video];
    render(<SlideRenderHost />);
    let result!: ReturnType<typeof resultOf>;
    act(() => { result = resultOf(renderToImage({ id: 'live', scene: buildRenderScene(renderingSlide('live'), []), videoTime: (src) => (src === 'clip' ? 42 : null) }, { width: 400 })); });
    await advanceFrames(4);
    // Not the very end: no frame is there. And nothing is captured before the video has got there.
    expect(times).toEqual([9.95]);
    expect(stageControl.toCanvas).not.toHaveBeenCalled();
    video.dispatchEvent(new Event('seeked'));
    await advanceFrames(2);
    expect(await result).toMatchObject({ value: { slideId: 'live', width: 400 } });
    expect(stageControl.draw).toHaveBeenCalledOnce();
    expect(fixture.calls).toEqual([]);
  });

  it('draws a picture in place of a video, and opens none', async () => {
    const group = renderingElement('group', 'group', { children: [renderingElement('clip', 'video', { src: 'clip', autoplay: true, loop: true, crop: { x: 0, y: 0, width: 0.5, height: 1 } })] });
    const scene = withVideoPictures(buildRenderScene(renderingSlide('s', { background: { type: 'video', src: 'bg', mediaAssetId: null, fit: 'cover' } }),
      [group, renderingElement('other', 'video', { src: 'other', autoplay: true, loop: true })]), (src) => ({ clip: 'clip.jpg', bg: null })[src]);
    expect(scene.slide.background).toBeNull();
    expect(scene.nodes[0]!.children![0]!.element).toMatchObject({ type: 'image', payload: { src: 'clip.jpg', fit: 'contain', crop: { width: 0.5 } } });
    expect(scene.nodes[1]!.element.type).toBe('video');
    fixture.scenes.set('media', buildRenderScene(renderingSlide('media'), [renderingElement('clip', 'video', { src: 'clip', autoplay: true, loop: true })]));
    render(<SlideRenderHost />);
    let result!: ReturnType<typeof resultOf>;
    // Left out, so there is nothing to wait for.
    act(() => { result = resultOf(renderToImage({ id: 'media', videoPicture: () => null }, { width: 400 })); });
    await advanceFrames(4);
    expect(await result).toMatchObject({ value: { slideId: 'media' } });
  });

  it('reports a missing stage and capture failure while continuing subsequent jobs', async () => {
    stageControl.mounted = false;
    const view = render(<SlideRenderHost />);
    let missing!: ReturnType<typeof resultOf>;
    act(() => { missing = resultOf(renderSlideToImage('plain')); });
    expect(await missing).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
    view.unmount();
    stageControl.mounted = true;
    stageControl.toDataURL.mockImplementation(() => { throw new Error('tainted'); });
    mockLayer.getNativeCanvasElement.mockReturnValue(null);
    render(<SlideRenderHost />);
    let capture!: ReturnType<typeof resultOf>;
    act(() => { capture = resultOf(renderSlideToImage('plain')); });
    await advanceFrames();
    expect(await capture).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
  });

  it('continues the queue when resolving a slide scene fails', async () => {
    fixture.failing.add('invalid');
    render(<SlideRenderHost />);
    let invalid!: ReturnType<typeof resultOf>;
    let next!: ReturnType<typeof resultOf>;
    act(() => {
      invalid = resultOf(renderSlideToImage('invalid'));
      next = resultOf(renderSlideToImage('plain'));
    });
    expect(await invalid).toEqual({ error: expect.objectContaining({ code: 'capture-failed', message: expect.stringContaining('Invalid slide content') }) });
    await advanceFrames();
    expect(await next).toEqual({ value: expect.objectContaining({ slideId: 'plain' }) });
  });

  it('uses the bitmap fallback when direct canvas export fails', async () => {
    stageControl.toDataURL.mockImplementation(() => { throw new Error('export unavailable'); });
    const close = vi.fn();
    const drawImage = vi.fn();
    const canvasSizes: number[][] = [];
    const convertToBlob = vi.fn(async () => new Blob(['pixels'], { type: 'image/png' }));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1600, height: 900, close })));
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) { canvasSizes.push([width, height]); }
      getContext() { return { drawImage }; }
      convertToBlob = convertToBlob;
    });
    vi.stubGlobal('FileReader', class {
      result = 'data:image/png;base64,fallback';
      onload = () => {};
      readAsDataURL() { this.onload(); }
    });
    render(<SlideRenderHost />);
    let capture!: ReturnType<typeof resultOf>;
    act(() => { capture = resultOf(renderSlideToImage('plain', { width: 400, height: 180, format: 'jpeg', quality: 0.7 })); });
    await advanceFrames();
    expect(await capture).toEqual({ value: expect.objectContaining({ width: 400, height: 180, dataUrl: 'data:image/png;base64,fallback' }) });
    expect(createImageBitmap).toHaveBeenCalledWith(nativeCanvas);
    expect(canvasSizes).toEqual([[400, 180]]);
    expect(drawImage).toHaveBeenCalledWith(expect.objectContaining({ width: 1600, height: 900 }), 0, 0, 400, 180);
    expect(close).toHaveBeenCalledOnce();
    expect(convertToBlob).toHaveBeenCalledWith({ type: 'image/jpeg', quality: 0.7 });
  });

  it('resizes the complete direct capture to the requested width and height', async () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    const exportCanvas = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      return 'data:image/png;base64,' + this.width + 'x' + this.height;
    });
    render(<SlideRenderHost />);
    let capture!: ReturnType<typeof resultOf>;
    act(() => { capture = resultOf(renderSlideToImage('plain', { width: 400, height: 180 })); });
    await advanceFrames();
    expect(await capture).toEqual({ value: expect.objectContaining({ width: 400, height: 180, dataUrl: 'data:image/png;base64,400x180' }) });
    // The stage is only as large as the picture asked for, so its pixels are taken as they are.
    expect(stageControl.toCanvas).toHaveBeenCalledWith({ pixelRatio: 1 });
    expect(drawImage).toHaveBeenCalledWith(expect.objectContaining({ width: 400, height: 225 }), 0, 0, 400, 180);
    expect(exportCanvas).toHaveBeenCalledWith('image/png', undefined);
  });

  it('rejects invalid dimensions and continues with rounded pixel dimensions', async () => {
    render(<SlideRenderHost />);
    let invalid!: ReturnType<typeof resultOf>;
    let valid!: ReturnType<typeof resultOf>;
    act(() => {
      invalid = resultOf(renderSlideToImage('plain', { width: 0 }));
      valid = resultOf(renderSlideToImage('plain', { width: 399.6, height: 180.4 }));
    });
    await advanceFrames();
    expect(await invalid).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
    await advanceFrames();
    expect(await valid).toEqual({ value: expect.objectContaining({ width: 400, height: 180 }) });
  });

  it('rejects oversized output and intermediate rasters before mounting a stage', async () => {
    fixture.scenes.set('tall', buildRenderScene(renderingSlide('tall', { width: 1, height: 8192 }), []));
    const view = render(<SlideRenderHost />);
    let requests!: Array<ReturnType<typeof resultOf>>;
    act(() => {
      requests = [
        resultOf(renderSlideToImage('plain', { width: 400, height: 1_000_000 })),
        resultOf(renderSlideToImage('plain', { width: 8192, height: 8192 })),
        resultOf(renderSlideToImage('tall', { width: 4096, height: 100 })),
      ];
    });
    expect(await Promise.all(requests)).toEqual(Array.from({ length: 3 }, () => ({ error: expect.objectContaining({ code: 'capture-failed' }) })));
    expect(view.queryByTestId('konva-stage')).toBeNull();
    expect(stageControl.toCanvas).not.toHaveBeenCalled();
  });

  it('rejects corrupt scene dimensions and invalid device ratios without allocating a stage', async () => {
    const previousRatio = Konva.pixelRatio;
    const plain = fixture.scenes.get('plain')!;
    fixture.scenes.set('corrupt', { ...plain, width: 0 });
    fixture.scenes.set('wide', { ...plain, width: 20_000, height: 1 });
    const view = render(<SlideRenderHost />);
    try {
      for (const [id, ratio] of [['corrupt', 1], ['wide', 1], ['plain', -1]] as const) {
        Konva.pixelRatio = ratio;
        let capture!: ReturnType<typeof resultOf>;
        act(() => { capture = resultOf(renderSlideToImage(id)); });
        expect(await capture).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
        expect(view.queryByTestId('konva-stage')).toBeNull();
      }
    } finally {
      Konva.pixelRatio = previousRatio;
    }
  });

  it('bounds native high-DPI stage buffers while preserving a 4K output', async () => {
    const previousRatio = Konva.pixelRatio;
    Konva.pixelRatio = 2;
    try {
      fixture.scenes.set('large', buildRenderScene(renderingSlide('large', { width: 3840, height: 2160 }), []));
      const view = render(<SlideRenderHost />);
      let capture!: ReturnType<typeof resultOf>;
      act(() => { capture = resultOf(renderSlideToImage('large', { width: 3840 })); });
      expect(view.getByTestId('konva-stage')).toBeTruthy();
      const nativeWidth = Math.ceil(stageControl.width * 2);
      const nativeHeight = Math.ceil(stageControl.height * 2);
      expect(nativeWidth).toBeLessThanOrEqual(8192);
      expect(nativeHeight).toBeLessThanOrEqual(8192);
      expect(nativeWidth * nativeHeight).toBeLessThanOrEqual(16_777_216);
      expect(stageControl.width).toBeLessThan(3840);
      await advanceFrames();
      expect(await capture).toEqual({ value: expect.objectContaining({ width: 3840, height: 2160 }) });
    } finally {
      Konva.pixelRatio = previousRatio;
    }
  });

  it('rejects empty canvas encodes when both capture paths fail', async () => {
    stageControl.toDataURL.mockReturnValue('data:,');
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1600, height: 900, close })));
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob([]); }
    });
    render(<SlideRenderHost />);
    let capture!: ReturnType<typeof resultOf>;
    act(() => { capture = resultOf(renderSlideToImage('plain')); });
    await advanceFrames();
    expect(await capture).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes the bitmap when fallback canvas creation fails', async () => {
    stageControl.toDataURL.mockImplementation(() => { throw new Error('export unavailable'); });
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 450, close })));
    vi.stubGlobal('OffscreenCanvas', class {
      constructor() { throw new Error('No offscreen canvas'); }
    });
    render(<SlideRenderHost />);
    let capture!: ReturnType<typeof resultOf>;
    act(() => { capture = resultOf(renderSlideToImage('plain')); });
    await advanceFrames();
    expect(await capture).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
    expect(close).toHaveBeenCalledOnce();
  });

  it('continues after a font readiness rejection', async () => {
    const previous = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.reject(new Error('Font loading failed')) } });
    try {
      render(<SlideRenderHost />);
      let capture!: ReturnType<typeof resultOf>;
      act(() => { capture = resultOf(renderSlideToImage('plain')); });
      await advanceFrames();
      expect(await capture).toEqual({ value: expect.objectContaining({ slideId: 'plain' }) });
    } finally {
      if (previous) Object.defineProperty(document, 'fonts', previous);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('reports a failed bitmap data conversion as a capture failure', async () => {
    stageControl.toDataURL.mockImplementation(() => { throw new Error('export unavailable'); });
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 450, close })));
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob(['pixels']); }
    });
    vi.stubGlobal('FileReader', class {
      onerror = () => {};
      readAsDataURL() { this.onerror(); }
    });
    render(<SlideRenderHost />);
    let capture!: ReturnType<typeof resultOf>;
    act(() => { capture = resultOf(renderSlideToImage('plain')); });
    await advanceFrames();
    expect(await capture).toEqual({ error: expect.objectContaining({ code: 'capture-failed' }) });
    expect(close).toHaveBeenCalledOnce();
  });

  it('rejects active and queued requests when the host unmounts', async () => {
    fixture.scenes.set('blocked', buildRenderScene(renderingSlide('blocked', {
      background: { type: 'image', src: 'never', mediaAssetId: null, fit: 'cover' },
    }), []));
    const view = render(<SlideRenderHost />);
    const settled = vi.fn();
    let active!: ReturnType<typeof resultOf>;
    let queued!: ReturnType<typeof resultOf>;
    act(() => {
      active = resultOf(renderSlideToImage('blocked')).then((result) => { settled(result); return result; });
      queued = resultOf(renderSlideToImage('plain')).then((result) => { settled(result); return result; });
    });
    view.unmount();
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toHaveBeenCalledTimes(2);
    expect(await active).toEqual({ error: expect.objectContaining({ code: 'not-mounted' }) });
    expect(await queued).toEqual({ error: expect.objectContaining({ code: 'not-mounted' }) });
    await advanceFrames();
    expect(stageControl.toDataURL).not.toHaveBeenCalled();
  });

  it('preserves typed errors for callers', () => {
    const error = new SlideRenderError('timeout', 'slow');
    expect(error).toMatchObject({ name: 'SlideRenderError', code: 'timeout', message: 'slow' });
  });
});
