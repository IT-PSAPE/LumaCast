// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Thumbnail } from '../../../apps/cast/renderer/components/display/thumbnail';
import { SceneFrame } from '../../../apps/cast/renderer/components/display/scene-frame';
import { LazySceneStage } from '../../../apps/cast/renderer/components/display/lazy-scene-stage';
import { MediaThumbnailPreview } from '../../../apps/cast/renderer/components/display/media-thumbnail-preview';
import { MediaAssetIcon } from '../../../apps/cast/renderer/components/display/entity-icon';
import { ItemIcon } from '../../../apps/cast/renderer/components/display/item-icon';
import { PlaylistIcon, PLAYLIST_ICONS } from '../../../apps/cast/renderer/components/display/playlist-icon';
import type { MediaAsset, RenderScene } from '@lumacast/composition';

const fixture = vi.hoisted(() => ({
  derivative: { asset: null as unknown, displaySrc: null as string | null, status: 'idle' },
  visibility: vi.fn(),
}));

vi.mock('@lumacast/ui', async () => ({
  ...await import('../../../packages/ui/src/cn'),
  ...await import('../../../packages/ui/src/cv'),
  List: ({ className }: { className?: string }) => <svg className={className} data-icon="list" />,
}));
vi.mock('@renderer/components/layout/bin-shell', () => ({ useBinScrollRoot: () => null }));
vi.mock('../../../apps/cast/renderer/hooks/use-media-derivative', () => ({
  useMediaDerivative: (_asset: MediaAsset, visible: boolean) => {
    fixture.visibility(visible);
    return fixture.derivative;
  },
}));
vi.mock('@renderer/rendering/scene-render-stage', () => ({
  SceneRenderStage: ({ scene, surface }: { scene: { name: string }; surface: string }) =>
    <div data-testid="rendered-stage">{scene.name}:{surface}</div>,
}));

class Intersection {
  static all: Intersection[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: IntersectionObserverCallback, readonly options: IntersectionObserverInit) {
    Intersection.all.push(this);
  }
  change(isIntersecting: boolean) {
    this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}
class Resize {
  static all: Resize[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(readonly callback: ResizeObserverCallback) { Resize.all.push(this); }
  change() { this.callback([], this as unknown as ResizeObserver); }
}

beforeEach(() => {
  Intersection.all = [];
  Resize.all = [];
  vi.stubGlobal('IntersectionObserver', Intersection);
  vi.stubGlobal('ResizeObserver', Resize);
  fixture.visibility.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('thumbnail controls', () => {
  it('activates tiles by click or plain Enter and Space without activating from nested fields', () => {
    const click = vi.fn();
    const keyDown = vi.fn();
    render(
      <Thumbnail.Tile onClick={click} onKeyDown={keyDown} selected variant="slide" aspectRatio={2}>
        <Thumbnail.Body>Preview</Thumbnail.Body>
        <Thumbnail.Caption><input aria-label="Name" /></Thumbnail.Caption>
        <Thumbnail.Overlay position="top-left">Live</Thumbnail.Overlay>
        <Thumbnail.Overlay position="bottom-right">Ready</Thumbnail.Overlay>
      </Thumbnail.Tile>,
    );
    const tile = screen.getByRole('button');
    expect(tile.tabIndex).toBe(0);
    expect(tile.querySelector('[style]')?.getAttribute('style')).toContain('--thumbnail-aspect-ratio: 2');
    fireEvent.keyDown(tile, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(tile, { key: ' ', repeat: true });
    fireEvent.keyDown(tile, { key: 'Enter' });
    fireEvent.keyDown(tile, { key: ' ' });
    fireEvent.keyDown(tile, { key: 'Escape' });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    fireEvent.click(tile);
    expect(click).toHaveBeenCalledTimes(3);
    expect(keyDown).toHaveBeenCalledTimes(6);
    expect(screen.getByText('Live').className).toContain('left-1');
    expect(screen.getByText('Ready').className).toContain('bottom-1');
  });

  it('renders conditional overlays with fragment and component children', () => {
    function Status() { return <strong>Ready</strong>; }
    const showWarning = false;
    const view = render(
      <Thumbnail.Tile>
        <Thumbnail.Body>Preview</Thumbnail.Body>
        {showWarning && <Thumbnail.Overlay>Warning</Thumbnail.Overlay>}
        <Thumbnail.Overlay position="cover"><><span>First</span><span>Second</span></></Thumbnail.Overlay>
        <Thumbnail.Overlay position="bottom-left"><Status /></Thumbnail.Overlay>
        <Thumbnail.Overlay key="label" position="bottom-right"><strong>Live</strong></Thumbnail.Overlay>
      </Thumbnail.Tile>,
    );
    expect(screen.getByText('First')).toBeTruthy();
    expect(screen.getByText('Second')).toBeTruthy();
    expect(screen.getByText('Ready')).toBeTruthy();
    expect(screen.getByText('Live')).toBeTruthy();
    expect(screen.queryByText('Warning')).toBeNull();
    expect(view.container.querySelector('[role="button"]')).toBeNull();
  });

  it('honors caller keyboard handling and renders row previews and overlay positions', () => {
    const click = vi.fn();
    render(
      <Thumbnail.Row role="option" tabIndex={-1} onClick={click} onKeyDown={(event) => event.preventDefault()}>
        <Thumbnail.Preview>Thumbnail</Thumbnail.Preview>
        <Thumbnail.Body>Title</Thumbnail.Body>
        <Thumbnail.Overlay position="cover">Cover</Thumbnail.Overlay>
        <Thumbnail.Overlay position="bottom-left">Bottom</Thumbnail.Overlay>
        <Thumbnail.Overlay>Top</Thumbnail.Overlay>
      </Thumbnail.Row>,
    );
    const row = screen.getByRole('option');
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(click).not.toHaveBeenCalled();
    expect(row.tabIndex).toBe(-1);
    expect(screen.getByText('Thumbnail')).toBeTruthy();
    expect(screen.getByText('Title')).toBeTruthy();
    expect(screen.getByText('Cover').className).toContain('inset-0');
    expect(screen.getByText('Bottom').className).toContain('bottom-1');
    expect(screen.getByText('Top').className).toContain('right-1');
  });
});

describe('scene frames', () => {
  it('fills using a safe aspect ratio and optionally draws a checkerboard', () => {
    const { container } = render(<SceneFrame width={0} height={-2} checkerboard><span>Scene</span></SceneFrame>);
    expect((container.firstElementChild as HTMLElement).style.aspectRatio).toBe('1 / 1');
    expect(container.querySelectorAll('div')).toHaveLength(3);
    expect(screen.getByText('Scene')).toBeTruthy();
  });

  it('fits and recenters on resize, including zero-sized containers, then disconnects', () => {
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 300, height: 100 } as DOMRect);
    const view = render(<SceneFrame width={200} height={100} fit="contain" checkerboard><span>Scene</span></SceneFrame>);
    const frame = view.container.firstElementChild?.firstElementChild as HTMLElement;
    expect(frame.style.width).toBe('200px');
    expect(frame.style.height).toBe('100px');
    bounds.mockReturnValue({ width: 0, height: 0 } as DOMRect);
    act(() => Resize.all[0].change());
    expect(frame.style.width).toBe('1px');
    expect(frame.style.height).toBe('0.5px');
    view.unmount();
    expect(Resize.all[0].disconnect).toHaveBeenCalledOnce();
  });

  it('mounts a lazy scene near the viewport and releases it outside the wider margin', async () => {
    const scene = { name: 'Opening' } as unknown as RenderScene;
    const view = render(<LazySceneStage scene={scene} surface="list" />);
    expect(Intersection.all.map((entry) => entry.options.rootMargin)).toEqual(['240px', '1200px']);
    expect(screen.queryByTestId('rendered-stage')).toBeNull();
    act(() => Intersection.all[0].change(true));
    expect((await screen.findByTestId('rendered-stage')).textContent).toBe('Opening:list');
    act(() => Intersection.all[0].change(false));
    expect(screen.queryByTestId('rendered-stage')).toBeTruthy();
    act(() => Intersection.all[1].change(false));
    expect(screen.queryByTestId('rendered-stage')).toBeNull();
    view.unmount();
    expect(Intersection.all.every((entry) => entry.disconnect.mock.calls.length === 1)).toBe(true);
  });
});

describe('media thumbnail states', () => {
  const asset = { id: 'photo', name: 'Photo', type: 'image' } as MediaAsset;
  it('requests derivatives only near view and recovers from a broken thumbnail when the source changes', () => {
    fixture.derivative = { asset, displaySrc: '/first.png', status: 'ready' };
    const view = render(<MediaThumbnailPreview asset={asset} surface="asset-bin" />);
    expect(fixture.visibility).toHaveBeenLastCalledWith(false);
    act(() => Intersection.all[0].change(true));
    expect(fixture.visibility).toHaveBeenLastCalledWith(true);
    const image = screen.getByRole('img', { name: 'Photo' });
    expect(image.getAttribute('crossorigin')).toBe('anonymous');
    fireEvent.error(image);
    expect(screen.getByText('Missing media')).toBeTruthy();
    fixture.derivative = { asset, displaySrc: '/second.png', status: 'ready' };
    view.rerender(<MediaThumbnailPreview asset={asset} surface="asset-bin" />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/second.png');
    act(() => Intersection.all[1].change(false));
    expect(fixture.visibility).toHaveBeenLastCalledWith(false);
    view.unmount();
    expect(Intersection.all.every((entry) => entry.disconnect.mock.calls.length === 1)).toBe(true);
  });

  it('shows missing, pending, and nonvisual assets in both surfaces', () => {
    fixture.derivative = { asset, displaySrc: null, status: 'missing' };
    const view = render(<MediaThumbnailPreview asset={asset} surface="overlay-picker" />);
    expect(screen.getByText('Missing media')).toBeTruthy();
    fixture.derivative = { asset, displaySrc: null, status: 'generating' };
    view.rerender(<MediaThumbnailPreview asset={asset} surface="overlay-picker" />);
    expect(screen.queryByText('Missing media')).toBeNull();
    expect(view.container.querySelector('svg')?.getAttribute('class')).toContain('animate-pulse');
    const audio = { ...asset, type: 'audio' } as MediaAsset;
    fixture.derivative = { asset: audio, displaySrc: null, status: 'idle' };
    view.rerender(<MediaThumbnailPreview asset={audio} surface="asset-bin" />);
    expect(screen.getByText('audio')).toBeTruthy();
    const video = { ...asset, type: 'video' } as MediaAsset;
    fixture.derivative = { asset: video, displaySrc: '/poster.jpg', status: 'ready' };
    view.rerender(<MediaThumbnailPreview asset={video} surface="overlay-picker" />);
    expect(screen.getByRole('img').className).toContain('object-contain');
  });
});

it('selects icons for media, content items and playlist names with a default fallback', () => {
  const view = render(<MediaAssetIcon asset="image" />);
  const imagePath = view.container.innerHTML;
  view.rerender(<MediaAssetIcon asset={{ type: 'audio' }} />);
  expect(view.container.innerHTML).not.toBe(imagePath);
  view.rerender(<MediaAssetIcon asset="video" />);
  expect(view.container.querySelector('svg')).toBeTruthy();
  view.rerender(<ItemIcon entity="lyric" />);
  const lyricPath = view.container.innerHTML;
  view.rerender(<ItemIcon entity={{ type: 'presentation' }} />);
  expect(view.container.innerHTML).not.toBe(lyricPath);
  expect(new Set(PLAYLIST_ICONS.map((icon) => icon.id)).size).toBe(PLAYLIST_ICONS.length);
  view.rerender(<PlaylistIcon icon="sun" className="custom" />);
  const sun = view.container.innerHTML;
  expect(view.container.querySelector('svg')?.getAttribute('class')).toContain('custom');
  view.rerender(<PlaylistIcon icon={null} />);
  const fallback = view.container.innerHTML;
  view.rerender(<PlaylistIcon icon="unknown" />);
  expect(view.container.innerHTML).toBe(fallback);
  expect(view.container.innerHTML).not.toBe(sun);
});
