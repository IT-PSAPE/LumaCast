import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MediaAsset } from '@lumacast/composition';
import { MediaThumbnail } from '../../../../../../../apps/cast/renderer/features/assets/media/media-thumbnail';
import { MediaThumbnail as OverlayMediaThumbnail } from '../../../../../../../apps/cast/renderer/components/overlays/media-thumbnail';

const { useMediaDerivative } = vi.hoisted(() => ({
  useMediaDerivative: vi.fn(),
}));

vi.mock('../../../../../../../apps/cast/renderer/hooks/use-media-derivative', () => ({
  useMediaDerivative,
}));

class FakeIntersectionObserver {
  constructor(readonly callback: IntersectionObserverCallback) {}
  observe = vi.fn();
  disconnect = vi.fn();
  unobserve = vi.fn();
  takeRecords = vi.fn(() => []);
}

function videoAsset(): MediaAsset {
  return {
    id: 'video-1',
    name: 'Clip',
    type: 'video',
    src: 'managed://video-1',
    width: 1280,
    height: 720,
    duration: 12,
    codec: 'h264',
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('MediaThumbnail derivative rendering', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('does not render the raw asset source while derivative generation is still pending', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), thumbnailSrc: null },
      displaySrc: null,
      status: 'generating',
    });

    const { container } = render(<MediaThumbnail asset={videoAsset()} />);

    expect(screen.queryByRole('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('renders the opaque thumbnail source once available', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), thumbnailSrc: 'managed://thumb-1' },
      displaySrc: 'managed://thumb-1',
      status: 'ready',
    });

    render(<MediaThumbnail asset={videoAsset()} />);

    const image = screen.getByRole('img');
    expect(image.getAttribute('src')).toBe('managed://thumb-1');
    expect(image.className).toContain('object-contain');
    expect(image.className).not.toContain('object-cover');
  });

  it('fits an image inside the tile without cropping and leaves the checkerboard visible behind it', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    const tallImage: MediaAsset = { ...videoAsset(), id: 'image-1', name: 'Portrait', type: 'image', width: 300, height: 900, duration: null, codec: null };
    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...tallImage, thumbnailSrc: 'managed://thumb-2' },
      displaySrc: 'managed://thumb-2',
      status: 'ready',
    });

    render(<MediaThumbnail asset={tallImage} />);

    const image = screen.getByRole('img');
    expect(image.className).toContain('object-contain');
    expect(image.className).not.toContain('object-cover');
    expect(image.className).not.toContain('bg-black');
  });

  it('shows the explicit missing-source state when derivative generation fails', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), thumbnailSrc: null },
      displaySrc: null,
      status: 'missing',
    });

    render(<MediaThumbnail asset={videoAsset()} />);

    expect(screen.getByText('Missing media')).not.toBeNull();
  });

  it('keeps overlay picker image cropping while sharing the thumbnail lifecycle', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), type: 'image', thumbnailSrc: 'managed://thumb-cover' },
      displaySrc: 'managed://thumb-cover',
      status: 'ready',
    });

    render(<OverlayMediaThumbnail asset={{ ...videoAsset(), type: 'image' }} />);

    const image = screen.getByRole('img');
    expect(image.getAttribute('src')).toBe('managed://thumb-cover');
    expect(image.className).toContain('object-cover');
  });

  it('recovers from a broken overlay thumbnail when the derivative source changes', () => {
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), thumbnailSrc: 'managed://thumb-broken' },
      displaySrc: 'managed://thumb-broken',
      status: 'ready',
    });

    const { rerender } = render(<OverlayMediaThumbnail asset={videoAsset()} />);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByText('Missing media')).not.toBeNull();

    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), thumbnailSrc: 'managed://thumb-recovered' },
      displaySrc: 'managed://thumb-recovered',
      status: 'ready',
    });
    rerender(<OverlayMediaThumbnail asset={videoAsset()} />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('managed://thumb-recovered');

    vi.mocked(useMediaDerivative).mockReturnValue({
      asset: { ...videoAsset(), thumbnailSrc: 'managed://thumb-broken' },
      displaySrc: 'managed://thumb-broken',
      status: 'ready',
    });
    rerender(<OverlayMediaThumbnail asset={videoAsset()} />);
    expect(screen.getByRole('img').getAttribute('src')).toBe('managed://thumb-broken');
    expect(screen.queryByText('Missing media')).toBeNull();
  });
});
