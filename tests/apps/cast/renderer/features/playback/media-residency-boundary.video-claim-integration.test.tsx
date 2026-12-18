import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemRef, SceneSurface, SlideElement } from '@lumacast/composition';
import { SceneNodeMedia } from '@lumacast/canvas';
import { SceneSlideBackground } from '@lumacast/canvas';
import { itemRow, residencyState as mockState, slide } from '../../../../../support/media-residency-fixtures';
import { MediaResidencyBoundary } from '../../../../../../apps/cast/renderer/features/playback/media-residency-boundary';

let lastImageProps: Record<string, unknown> | null = null;

vi.mock('react-konva', () => ({
  Group: ({ children }: { children?: React.ReactNode }) => <>{children ?? null}</>,
  Image: (props: Record<string, unknown>) => {
    lastImageProps = props;
    return null;
  },
  Line: () => null,
  Rect: () => null,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => import('../../../../../support/media-residency-fixtures').then((m) => m.navigationModule));
vi.mock('../../../../../../apps/cast/renderer/contexts/slide-context', () => import('../../../../../support/media-residency-fixtures').then((m) => m.slidesModule));
vi.mock('../../../../../../apps/cast/renderer/contexts/playback/playback-context', () => import('../../../../../support/media-residency-fixtures').then((m) => m.playbackModule));
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => import('../../../../../support/media-residency-fixtures').then((m) => m.projectContentModule));

function videoElement(id: string, src: string): SlideElement {
  return {
    id,
    slideId: 'slide-2',
    type: 'video',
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
    payload: { src, autoplay: false, loop: false, muted: true, playbackRate: 1 },
  };
}

function mediaAsset(src: string) {
  return {
    id: src,
    name: src,
    type: 'video' as const,
    src,
    width: 1920,
    height: 1080,
    duration: null,
    codec: null,
    thumbnailSrc: `${src}.thumb`,
    order: 0,
    createdAt: '2026-08-21T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
  };
}

describe('MediaResidencyBoundary video claim integration', () => {
  const originalLoad = HTMLMediaElement.prototype.load;
  const originalPlay = HTMLMediaElement.prototype.play;
  const originalPause = HTMLMediaElement.prototype.pause;
  const pausedDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused');
  const readyStateDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState');
  const endedDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'ended');
  const videoWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth');
  const videoHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoHeight');

  beforeEach(() => {
    lastImageProps = null;
    HTMLMediaElement.prototype.load = vi.fn();
    HTMLMediaElement.prototype.play = vi.fn(async function play(this: HTMLMediaElement) {
      this.dataset.paused = '0';
    }) as typeof HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.pause = vi.fn(function pause(this: HTMLMediaElement) {
      this.dataset.paused = '1';
    }) as typeof HTMLMediaElement.prototype.pause;
    Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
      configurable: true,
      get() {
        return this.dataset.paused !== '0';
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      configurable: true,
      get() {
        return HTMLMediaElement.HAVE_CURRENT_DATA;
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'ended', {
      configurable: true,
      get() {
        return false;
      },
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
      configurable: true,
      get() {
        return 1920;
      },
    });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
      configurable: true,
      get() {
        return 1080;
      },
    });
  });

  afterEach(() => {
    cleanup();
    HTMLMediaElement.prototype.load = originalLoad;
    HTMLMediaElement.prototype.play = originalPlay;
    HTMLMediaElement.prototype.pause = originalPause;
    if (pausedDescriptor) Object.defineProperty(HTMLMediaElement.prototype, 'paused', pausedDescriptor);
    if (readyStateDescriptor) Object.defineProperty(HTMLMediaElement.prototype, 'readyState', readyStateDescriptor);
    if (endedDescriptor) Object.defineProperty(HTMLMediaElement.prototype, 'ended', endedDescriptor);
    if (videoWidthDescriptor) Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', videoWidthDescriptor);
    if (videoHeightDescriptor) Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', videoHeightDescriptor);
  });

  it('adopts a boundary-created next-slide node claim through the concrete consumer key', () => {
    const currentItem = { type: 'presentation', id: 'presentation-1' } satisfies ItemRef;
    const slide1 = slide('slide-1', currentItem, null, 0, 'video');
    const slide2 = slide('slide-2', currentItem, null, 1, 'video');

    mockState.navigation.currentItemRef = currentItem;
    mockState.navigation.currentPlaylistEntryId = 'row-1';
    mockState.navigation.currentOutputItemRef = currentItem;
    mockState.navigation.currentOutputPlaylistEntryId = 'row-1';
    mockState.navigation.currentPlaylistRows = [itemRow('row-1', currentItem, 0)];
    mockState.slides.currentSlide = slide1;
    mockState.slides.currentSlideIndex = 0;
    mockState.slides.liveSlide = slide1;
    mockState.slides.liveSlideIndex = 0;
    mockState.slides.liveElements = [];
    mockState.project.slidesForItemRef = () => [slide1, slide2];
    mockState.project.slideElementsBySlideId = new Map([
      ['slide-1', []],
      ['slide-2', [videoElement('next-video', 'asset://next-video.mp4')]],
    ]);
    mockState.project.mediaAssets = [mediaAsset('asset://next-video.mp4')];

    const view = render(
      <MediaResidencyBoundary>
        <div />
      </MediaResidencyBoundary>,
    );

    view.rerender(
      <MediaResidencyBoundary>
        <SceneNodeMedia
          node={{
            id: 'node-1',
            element: {
              ...videoElement('next-video', 'asset://next-video.mp4'),
              slideId: 'slide-2',
            },
            visual: {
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
            },
            isVideo: true,
            proxyMediaKey: null,
          }}
          surface={'show' satisfies SceneSurface}
        />
      </MediaResidencyBoundary>,
    );

    expect(lastImageProps?.image).toBeInstanceOf(HTMLVideoElement);
  });

  it('adopts a boundary-created next-slide background claim through the concrete consumer key', () => {
    const currentItem = { type: 'presentation', id: 'presentation-1' } satisfies ItemRef;
    const slide1 = slide('slide-1', currentItem, null, 0, 'video');
    const slide2 = slide('slide-2', currentItem, 'asset://next-background.mp4', 1, 'video');

    mockState.navigation.currentItemRef = currentItem;
    mockState.navigation.currentPlaylistEntryId = 'row-1';
    mockState.navigation.currentOutputItemRef = currentItem;
    mockState.navigation.currentOutputPlaylistEntryId = 'row-1';
    mockState.navigation.currentPlaylistRows = [itemRow('row-1', currentItem, 0)];
    mockState.slides.currentSlide = slide1;
    mockState.slides.currentSlideIndex = 0;
    mockState.slides.liveSlide = slide1;
    mockState.slides.liveSlideIndex = 0;
    mockState.slides.liveElements = [];
    mockState.project.slidesForItemRef = () => [slide1, slide2];
    mockState.project.slideElementsBySlideId = new Map([
      ['slide-1', []],
      ['slide-2', []],
    ]);
    mockState.project.mediaAssets = [mediaAsset('asset://next-background.mp4')];

    const view = render(
      <MediaResidencyBoundary>
        <div />
      </MediaResidencyBoundary>,
    );

    view.rerender(
      <MediaResidencyBoundary>
        <SceneSlideBackground
          background={{ type: 'video', src: 'asset://next-background.mp4', fit: 'cover', mediaAssetId: 'asset://next-background.mp4' }}
          ownerId="slide-2"
          width={1920}
          height={1080}
          surface={'show' satisfies SceneSurface}
        />
      </MediaResidencyBoundary>,
    );

    expect(lastImageProps?.image).toBeInstanceOf(HTMLVideoElement);
  });
});
