import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VideoFilmstripTrack } from '../../../../../../apps/cast/renderer/features/playback/video-filmstrip-track';

vi.mock('../../../../../../apps/cast/renderer/features/playback/use-video-filmstrip', () => ({
  useVideoFilmstrip: () => ({ frames: ['frame-1', 'frame-2', 'frame-3'], status: 'ready' }),
}));

// jsdom has no Pointer Events capture API; Base UI's Slider calls it
// unconditionally on pointerdown when a pointerId is present. Restored in
// afterAll so the stub does not leak into other test files sharing a worker.
const hadNativePointerCapture = typeof Element !== 'undefined' && Boolean(Element.prototype.setPointerCapture);
if (!hadNativePointerCapture) {
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
}
afterAll(() => {
  if (!hadNativePointerCapture) {
    delete (Element.prototype as { setPointerCapture?: unknown }).setPointerCapture;
    delete (Element.prototype as { releasePointerCapture?: unknown }).releasePointerCapture;
    delete (Element.prototype as { hasPointerCapture?: unknown }).hasPointerCapture;
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('renders sampled frames and uses the filmstrip as the scrubber', () => {
  const onSeek = vi.fn();
  const onScrubStart = vi.fn();
  const onScrubEnd = vi.fn();
  const view = render(
    <VideoFilmstripTrack
      src="cast-media://video"
      duration={20}
      currentTime={5}
      disabled={false}
      onSeek={onSeek}
      onScrubStart={onScrubStart}
      onScrubEnd={onScrubEnd}
    />,
  );

  const frames = [...view.container.querySelectorAll('img')];
  expect(frames).toHaveLength(3);
  for (const frame of frames) {
    expect(frame.className).toContain('object-contain');
    expect(frame.className).not.toContain('object-cover');
  }
  // The overlay slider fills the strip: a press at the middle seeks to half the duration.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON: () => ({}),
  } as DOMRect);
  const surface = view.container.querySelector('.cursor-crosshair') as HTMLElement;
  fireEvent.pointerDown(surface, { pointerId: 7, isPrimary: true, button: 0, clientX: 50, clientY: 5 });
  expect(onScrubStart).toHaveBeenCalledTimes(1);
  expect(onSeek).toHaveBeenLastCalledWith(10);
  fireEvent.pointerUp(surface, { pointerId: 7, isPrimary: true, button: 0, clientX: 50, clientY: 5 });
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByRole('slider', { name: 'Video scrubber' }), { key: 'ArrowRight' });
  expect(onSeek).toHaveBeenLastCalledWith(5.01);
  expect(screen.getByText('0:05')).not.toBeNull();
  expect(screen.getByText('0:20')).not.toBeNull();
});

it('exposes a native range scrubber and disables it without a duration', () => {
  const onSeek = vi.fn();
  const { rerender } = render(
    <VideoFilmstripTrack
      src="cast-media://video"
      duration={20}
      currentTime={5}
      disabled={false}
      onSeek={onSeek}
      onScrubStart={vi.fn()}
      onScrubEnd={vi.fn()}
    />,
  );
  const scrubber = screen.getByRole('slider', { name: 'Video scrubber' }) as HTMLInputElement;
  expect(scrubber.type).toBe('range');
  expect([scrubber.min, scrubber.max, scrubber.step, scrubber.value]).toEqual(['0', '20', '0.01', '5']);
  fireEvent.change(scrubber, { target: { value: '5.01' } });
  expect(onSeek).toHaveBeenCalledWith(5.01);
  expect(scrubber).not.toBeDisabled();

  rerender(
    <VideoFilmstripTrack
      src="cast-media://video"
      duration={0}
      currentTime={0}
      disabled={false}
      onSeek={onSeek}
      onScrubStart={vi.fn()}
      onScrubEnd={vi.fn()}
    />,
  );
  expect(screen.getByRole('slider', { name: 'Video scrubber' })).toBeDisabled();
});
