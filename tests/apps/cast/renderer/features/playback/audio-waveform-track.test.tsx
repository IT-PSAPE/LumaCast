import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudioWaveformTrack } from '../../../../../../apps/cast/renderer/features/playback/audio-waveform-track';
import type { AudioSyncController } from '../../../../../../apps/cast/renderer/features/playback/audio-sync-editor';
vi.mock('../../../../../../apps/cast/renderer/features/playback/use-audio-waveform', () => ({ useAudioWaveform: () => ({ peaks: [.25, 1, .5], status: 'ready' }) }));
vi.mock('@lumacast/ui', async () => {
  const actual = await vi.importActual<typeof import('@lumacast/ui')>('@lumacast/ui');
  return {
    ...actual,
    Popover: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? <div>{children}</div> : null,
  };
});
afterEach(cleanup);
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

it('exposes the scrubber as a native range slider with 10ms steps and reports scrub start and end', () => {
  const controller: AudioSyncController = {
    assetId: 'a', enabled: false, itemRef: null, markers: [], error: null,
    syncSuspended: false, candidateItems: [], boundSlides: [], hasSavedSchedule: false,
    record: vi.fn(), setEnabled: vi.fn(), setItemRef: vi.fn(), setMarkerSlide: vi.fn(), setMarkerTime: vi.fn(), removeMarker: vi.fn(),
    seekToMarker: vi.fn(), removeSchedule: vi.fn(), resumeSync: vi.fn(),
  };
  const seek = vi.fn();
  render(<AudioWaveformTrack duration={10} currentTime={2} disabled={false} controller={controller} onSeek={seek} onScrubStart={vi.fn()} onScrubEnd={vi.fn()} />);
  const scrubber = screen.getByRole('slider', { name: 'Audio scrubber' }) as HTMLInputElement;
  // The browser steps a native range input with the arrow/Home/End/Page keys.
  expect(scrubber.type).toBe('range');
  expect([scrubber.min, scrubber.max, scrubber.step, scrubber.value]).toEqual(['0', '10', '0.01', '2']);
  fireEvent.change(scrubber, { target: { value: '2.01' } });
  expect(seek).toHaveBeenCalledWith(2.01);
  const onScrubStart = vi.fn();
  const onScrubEnd = vi.fn();
  cleanup();
  render(<AudioWaveformTrack duration={10} currentTime={2} disabled={false} controller={controller} onSeek={seek} onScrubStart={onScrubStart} onScrubEnd={onScrubEnd} />);
  const again = screen.getByRole('slider', { name: 'Audio scrubber' });
  fireEvent.pointerDown(again);
  expect(onScrubStart).toHaveBeenCalledTimes(1);
  fireEvent.pointerUp(again);
  expect(onScrubEnd).toHaveBeenCalledTimes(1);
  fireEvent.blur(again);
  expect(onScrubEnd).toHaveBeenCalledTimes(2);
});
