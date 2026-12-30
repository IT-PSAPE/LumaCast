// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ toast: vi.fn(), skip: (_src: string) => undefined as void, failed: false }));
vi.mock('@lumacast/ui', () => ({ useToast: () => ({ toast: fixture.toast }) }));
vi.mock('@lumacast/canvas', () => ({ subscribeToSkippedVideos: (listener: (src: string) => void) => { fixture.skip = listener; return () => undefined; } }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => {
  const asset = { id: 'a', src: 'a.mp4', name: 'Opener' };
  return { useVideo: () => ({ failed: fixture.failed, videoAssets: [asset], currentVideoAsset: asset }) };
});
import { VideoFaultNotices } from '../../../apps/cast/renderer/features/playback/video-fault-notices';

afterEach(cleanup);

it('names a damaged video once, however often a loop skips its spots, and says when one stops', () => {
  const view = render(<VideoFaultNotices />);
  act(() => { fixture.skip('a.mp4'); fixture.skip('a.mp4'); fixture.skip('slide.mp4'); });
  expect(fixture.toast.mock.calls.map(([options]) => [options.tone, options.title])).toEqual([['warning', 'Opener is damaged'], ['warning', 'A video is damaged']]);
  fixture.toast.mockClear();
  fixture.failed = true;
  view.rerender(<VideoFaultNotices />);
  view.rerender(<VideoFaultNotices />);
  expect(fixture.toast).toHaveBeenCalledOnce();
  expect(fixture.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error', title: 'Opener can’t be played' }));
});
