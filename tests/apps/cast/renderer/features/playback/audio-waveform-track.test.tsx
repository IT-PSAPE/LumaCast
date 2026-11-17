import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudioWaveformTrack } from '../../../../../../apps/cast/renderer/features/playback/audio-waveform-track';
import type { AudioSyncController } from '../../../../../../apps/cast/renderer/features/playback/audio-sync-editor';
vi.mock('../../../../../../apps/cast/renderer/features/playback/use-audio-waveform', () => ({ useAudioWaveform: () => ({ peaks: [.25, 1, .5], status: 'ready' }) }));
vi.mock('@lumacast/ui', async () => {
  const actual = await vi.importActual<typeof import('@lumacast/ui')>('@lumacast/ui');
  const Root = ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <div>{children}</div> : null;
  const Content = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  return {
    ...actual,
    Popover: Object.assign(Root, { Root, Content }),
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('shows markers on the waveform and opens only the selected marker editor', () => {
  const controller: AudioSyncController = {
    assetId: 'a', enabled: false, itemRef: null, markers: [{ id: 'm', timeMs: 1000, slideId: null }], error: null,
    syncSuspended: false, candidateItems: [], boundSlides: [], hasSavedSchedule: true,
    record: vi.fn(), setEnabled: vi.fn(), setItemRef: vi.fn(), setMarkerSlide: vi.fn(), setMarkerTime: vi.fn(), removeMarker: vi.fn(),
    seekToMarker: vi.fn(), removeSchedule: vi.fn(), resumeSync: vi.fn(),
  };
  const seek = vi.fn();
  const view = render(<AudioWaveformTrack duration={10} currentTime={0} disabled={false} controller={controller} onSeek={seek} onScrubStart={vi.fn()} onScrubEnd={vi.fn()} />);
  expect(view.container.querySelector('svg path')?.getAttribute('d')).toContain('M');
  expect(screen.queryByLabelText('Marker 1 time in seconds')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Marker 1, 0:01, Unassigned' }));
  expect(controller.seekToMarker).toHaveBeenCalledWith(1000);
  expect(screen.getByLabelText('Marker 1 time in seconds')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove marker' }));
  expect(controller.removeMarker).toHaveBeenCalledWith('m');
  fireEvent.change(screen.getByLabelText('Audio scrubber'), { target: { value: '3.25' } });
  expect(seek).toHaveBeenCalledWith(3.25);
});

it('exposes the scrubber as a named overlay slider with 10ms steps and reports scrub start and end', () => {
  const controller: AudioSyncController = {
    assetId: 'a', enabled: false, itemRef: null, markers: [], error: null,
    syncSuspended: false, candidateItems: [], boundSlides: [], hasSavedSchedule: false,
    record: vi.fn(), setEnabled: vi.fn(), setItemRef: vi.fn(), setMarkerSlide: vi.fn(), setMarkerTime: vi.fn(), removeMarker: vi.fn(),
    seekToMarker: vi.fn(), removeSchedule: vi.fn(), resumeSync: vi.fn(),
  };
  const seek = vi.fn();
  const onScrubStart = vi.fn();
  const onScrubEnd = vi.fn();
  for (const name of ['setPointerCapture', 'releasePointerCapture'] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: vi.fn() });
  }
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => true });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 64, width: 200, height: 64, toJSON: () => ({}),
  } as DOMRect);
  const view = render(<AudioWaveformTrack duration={10} currentTime={2} disabled={false} controller={controller} onSeek={seek} onScrubStart={onScrubStart} onScrubEnd={onScrubEnd} />);
  const scrubber = screen.getByRole('slider', { name: 'Audio scrubber' }) as HTMLInputElement;
  expect([scrubber.min, scrubber.max, scrubber.step, scrubber.value]).toEqual(['0', '10', '0.01', '2']);
  fireEvent.keyDown(scrubber, { key: 'ArrowRight' });
  expect(seek).toHaveBeenLastCalledWith(2.01);
  const surface = view.container.querySelector('.cursor-crosshair') as HTMLElement;
  fireEvent.pointerDown(surface, { pointerId: 1, isPrimary: true, button: 0, clientX: 100, clientY: 10 });
  expect(onScrubStart).toHaveBeenCalledTimes(1);
  expect(seek).toHaveBeenLastCalledWith(5);
  fireEvent.pointerUp(surface, { pointerId: 1, isPrimary: true, button: 0, clientX: 100, clientY: 10 });
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
  // A blur without a gesture does not report a scrub end.
  fireEvent.blur(scrubber);
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
});
