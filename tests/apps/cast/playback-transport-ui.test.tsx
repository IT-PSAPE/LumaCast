// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSchedule } from '@lumacast/automation';
import type { ItemRef, Slide } from '@lumacast/composition';
import { AudioTransportControls, VideoTransportControls } from '../../../apps/cast/renderer/features/playback/bin-transport-controls';

const fixture = vi.hoisted(() => ({
  audioArmed: true, videoArmed: true, playing: true, muted: false, loop: false,
  duration: 20, time: 3, overlay: false, suspended: false,
  waveform: 'ready' as 'loading' | 'ready' | 'unavailable',
  filmstrip: 'ready' as 'loading' | 'ready' | 'unavailable',
  schedules: [] as PlaybackSchedule[],
  audio: { pause: vi.fn(), play: vi.fn(), seekTo: vi.fn(), togglePlayback: vi.fn(), toggleMuted: vi.fn(), toggleLoop: vi.fn(), clearAudio: vi.fn(), setVolume: vi.fn() },
  video: { pause: vi.fn(), play: vi.fn(), seekTo: vi.fn(), togglePlayback: vi.fn(), toggleMuted: vi.fn(), toggleLoop: vi.fn(), setVolume: vi.fn() },
  clearLayer: vi.fn(),
  save: vi.fn(async (_schedule: PlaybackSchedule) => {}),
  remove: vi.fn(async (_id: string) => {}),
  resume: vi.fn(),
}));
const slides = [{ id: 'slide' }, { id: 'slide-2' }] as Slide[];
const lyrics = [{ id: 'song', title: 'Song title' }];
const presentations: { id: string; title: string }[] = [];
const slidesForItemRef = (ref: ItemRef) => ref.id === 'song' ? slides : [];

vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => ({
    ...fixture.audio, currentAudioAsset: fixture.audioArmed ? { id: 'audio', name: 'Song audio', src: 'audio:ui' } : null,
    isPlaying: fixture.playing, muted: fixture.muted, loopEnabled: fixture.loop,
    duration: fixture.duration, currentTime: fixture.time, volume: 0.43, getCurrentTime: () => fixture.time,
  }),
  useVideo: () => ({
    ...fixture.video, currentVideoAsset: fixture.videoArmed ? { id: 'video', name: 'Video clip', src: 'video:ui' } : null,
    isPlaying: fixture.playing, muted: fixture.muted, loopEnabled: fixture.loop,
    duration: fixture.duration, currentTime: fixture.time, volume: 0.65, getCurrentTime: () => fixture.time + 0.125,
  }),
  usePresentationLayerActions: () => ({ clearLayer: fixture.clearLayer }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ overlayStack: { stack: fixture.overlay ? ['dialog'] : [] } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/playback-schedules-context', () => ({
  usePlaybackSchedules: () => ({
    schedules: fixture.schedules, saveSchedule: fixture.save, deleteSchedule: fixture.remove,
    syncSuspended: fixture.suspended, resumeSync: fixture.resume,
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ lyrics, presentations, slidesForItemRef }),
}));
vi.mock('../../../apps/cast/renderer/features/playback/use-audio-waveform', () => ({
  useAudioWaveform: () => ({ status: fixture.waveform, peaks: fixture.waveform === 'ready' ? [0.5, 1] : [] }),
}));
vi.mock('../../../apps/cast/renderer/features/playback/use-video-filmstrip', () => ({
  useVideoFilmstrip: () => ({ status: fixture.filmstrip, frames: fixture.filmstrip === 'ready' ? ['data:image/jpeg;base64,frame'] : [] }),
}));

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.isPrimary = init.isPrimary ?? true;
  }
}

beforeEach(() => {
  Object.assign(fixture, {
    audioArmed: true, videoArmed: true, playing: true, muted: false, loop: false,
    duration: 20, time: 3, overlay: false, suspended: false,
    waveform: 'ready', filmstrip: 'ready', schedules: [],
  });
  vi.clearAllMocks();
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperties(HTMLElement.prototype, {
    setPointerCapture: { configurable: true, value: vi.fn() },
    hasPointerCapture: { configurable: true, value: vi.fn(() => false) },
    releasePointerCapture: { configurable: true, value: vi.fn() },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'hasPointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'releasePointerCapture');
});

function scrubSurface(name: string) {
  const slider = screen.getByRole('slider', { name });
  return slider.parentElement!.parentElement!;
}
async function openMore() {
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Sync slides with' }));
}
async function chooseSlide(marker: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: marker }), { key: 'ArrowDown' });
  const item = within(await screen.findByRole('listbox')).getByRole('option', { name: option });
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await act(async () => {});
}
function scrub(name: string) {
  const surface = scrubSurface(name);
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {},
  });
  fireEvent.pointerDown(surface, { button: 0, buttons: 1, pointerId: 1, isPrimary: true, clientX: 50 });
  fireEvent.pointerUp(surface, { button: 0, buttons: 0, pointerId: 1, isPrimary: true, clientX: 50 });
}

describe('playback transport controls', () => {
  it.each([
    ['Audio', AudioTransportControls, 'audio'],
    ['Video', VideoTransportControls, 'video'],
  ] as const)('uses exact shortcuts for the focused %s transport', (kind, Controls, key) => {
    fixture.playing = false;
    const { rerender } = render(<Controls />);
    const transport = screen.getByRole('region', { name: `${kind} transport` });
    const player = fixture[key];
    expect(transport.getAttribute('data-shortcut-panel')).toBe('transport');
    expect(transport.getAttribute('data-shortcut-id')).toBe(key);
    transport.focus();
    expect(document.activeElement).toBe(transport);
    expect(fireEvent.keyDown(transport, { key: ' ' })).toBe(false);
    expect(player.togglePlayback).toHaveBeenCalledOnce();
    fireEvent.keyDown(transport, { key: 'l' });
    fireEvent.keyDown(transport, { key: 'u' });
    expect(player.toggleLoop).toHaveBeenCalledOnce();
    expect(player.toggleMuted).toHaveBeenCalledOnce();
    fireEvent.keyDown(transport, { key: 'ArrowRight' });
    fireEvent.keyDown(transport, { key: 'ArrowLeft' });
    expect(player.seekTo).toHaveBeenNthCalledWith(1, 8);
    expect(player.seekTo).toHaveBeenNthCalledWith(2, 0);
    for (const event of [
      { key: 'l', ctrlKey: true },
      { key: 'u', shiftKey: true },
      { key: ' ', metaKey: true },
      { key: 'l', isComposing: true },
    ]) expect(fireEvent.keyDown(transport, event)).toBe(true);
    fireEvent.keyDown(transport, { key: 'l', repeat: true });
    expect(player.toggleLoop).toHaveBeenCalledOnce();

    // Buttons and sliders keep their activation and navigation keys.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Play' }), { key: ' ' });
    fireEvent.keyDown(screen.getByRole('slider', { name: `${kind} scrubber` }), { key: 'ArrowRight' });
    expect(player.togglePlayback).toHaveBeenCalledOnce();
    expect(player.seekTo.mock.calls.some(([time]) => time === 13)).toBe(false);

    fixture.overlay = true;
    rerender(<Controls />);
    expect(fireEvent.keyDown(transport, { key: 'u' })).toBe(true);
    expect(player.toggleMuted).toHaveBeenCalledOnce();
  });

  it('clamps seeks and stops transport shortcuts when no clip is picked', () => {
    fixture.time = 18;
    const { rerender } = render(<VideoTransportControls />);
    const transport = screen.getByRole('region', { name: 'Video transport' });
    fireEvent.keyDown(transport, { key: 'ArrowRight' });
    expect(fixture.video.seekTo).toHaveBeenCalledWith(20);
    fixture.videoArmed = false;
    rerender(<VideoTransportControls />);
    expect(transport.getAttribute('data-shortcut-id')).toBe('empty');
    fireEvent.keyDown(transport, { key: ' ' });
    fireEvent.keyDown(transport, { key: 'l' });
    expect(fixture.video.togglePlayback).not.toHaveBeenCalled();
    expect(fixture.video.toggleLoop).not.toHaveBeenCalled();
  });

  it('drives audio controls, pauses during scrubbing and resumes playback', () => {
    const { rerender } = render(<AudioTransportControls />);
    expect(screen.getByText('Song audio')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Audio volume' }).getAttribute('aria-valuetext')).toBe('43%');
    fireEvent.change(screen.getByRole('slider', { name: 'Audio volume' }), { target: { value: '28' } });
    expect(fixture.audio.setVolume).toHaveBeenCalledWith(0.28);
    expect(screen.getByText('0:03 / 0:20')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Previous|Next/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mute audio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Loop audio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop audio' }));
    expect(fixture.audio.togglePlayback).toHaveBeenCalledOnce();
    expect(fixture.audio.toggleMuted).toHaveBeenCalledOnce();
    expect(fixture.audio.toggleLoop).toHaveBeenCalledOnce();
    expect(fixture.audio.clearAudio).toHaveBeenCalledOnce();
    scrub('Audio scrubber');
    expect(fixture.audio.pause).toHaveBeenCalledOnce();
    expect(fixture.audio.seekTo).toHaveBeenCalledWith(10);
    expect(fixture.audio.play).toHaveBeenCalledOnce();

    fixture.playing = false;
    fixture.muted = true;
    fixture.loop = true;
    fixture.waveform = 'unavailable';
    rerender(<AudioTransportControls />);
    expect(screen.getByText('Waveform unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unmute audio' })).toBeTruthy();
    scrub('Audio scrubber');
    expect(fixture.audio.pause).toHaveBeenCalledOnce();
    expect(fixture.audio.play).toHaveBeenCalledOnce();
  });

  it('records M on an audio bin track inside the bin’s ignored Show scope', async () => {
    fixture.playing = false;
    render(<>
      <div data-shortcuts-scope="ignore">
        <div data-shortcuts-scope="audio-focus"><button>Track</button></div>
      </div>
      <AudioTransportControls />
    </>);
    const track = screen.getByRole('button', { name: 'Track' });
    expect(fireEvent.keyDown(track, { key: 'm', isComposing: true })).toBe(true);
    await act(async () => { expect(fireEvent.keyDown(track, { key: 'm' })).toBe(false); });
    expect(fixture.save).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: /Marker 1, 0:03, Unassigned/ })).toBeTruthy();
  });

  it('restricts the marker shortcut to the audio focus scope and cleans up its listener', async () => {
    const content = () => <><input aria-label="Outside" /><div data-shortcuts-scope="audio-focus"><input aria-label="Scoped input" /><div contentEditable suppressContentEditableWarning aria-label="Editable" /><div data-shortcuts-scope="ignore"><button>Ignored</button></div></div><AudioTransportControls /></>;
    const { rerender, unmount } = render(content());
    const scope = screen.getByText('Song audio');
    expect(fireEvent.keyDown(screen.getByLabelText('Outside'), { key: 'm' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByLabelText('Scoped input'), { key: 'm' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByLabelText('Editable'), { key: 'm' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Ignored' }), { key: 'm' })).toBe(true);
    expect(fireEvent.keyDown(scope, { key: 'm', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(scope, { key: 'm', repeat: true })).toBe(true);
    fixture.overlay = true;
    rerender(content());
    expect(fireEvent.keyDown(scope, { key: 'm' })).toBe(true);
    fixture.overlay = false;
    rerender(content());
    await act(async () => { expect(fireEvent.keyDown(scope, { key: 'm' })).toBe(false); });
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Marker 1, 0:03, Unassigned/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Marker 1, 0:03, Unassigned/ }));
    expect(fixture.audio.seekTo).toHaveBeenCalledWith(3);
    expect(screen.getByLabelText('Marker 1 time in seconds')).toBeTruthy();
    unmount();
    expect(fireEvent.keyDown(window, { key: 'm' })).toBe(true);
  });

  it('records at the video playhead from the bin, edits the filmstrip marker and keeps audio independent', async () => {
    const { rerender } = render(<><div data-shortcuts-scope="video-focus"><button>Clip</button></div><VideoTransportControls /></>);
    const track = screen.getByText('Clip');
    expect(fireEvent.keyDown(track, { key: 'm', shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(track, { key: 'm', repeat: true })).toBe(true);
    expect(fixture.save).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(track, { key: 'm' }); });
    expect(fixture.save).toHaveBeenCalledWith(expect.objectContaining({
      id: 'video:video', kind: 'video-sync', videoAssetId: 'video',
      markers: [expect.objectContaining({ timeMs: 3125, slideId: null })],
    }));
    await openMore();
    await act(async () => { fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Song title' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sync' })); });
    const saved = fixture.save.mock.calls.at(-1)![0];
    expect(saved).toMatchObject({ enabled: true, itemRef: { type: 'lyric', id: 'song' } });
    fixture.schedules = [saved];
    rerender(<AudioTransportControls />);
    expect(screen.queryByRole('button', { name: /^Marker 1/ })).toBeNull();
    rerender(<VideoTransportControls />);
    fireEvent.click(screen.getByRole('button', { name: /Marker 1, .*Slide 1/ }));
    expect(fixture.video.seekTo).toHaveBeenCalledWith(3.125);
    expect(fixture.audio.seekTo).not.toHaveBeenCalled();
    await chooseSlide('Marker 1 slide', 'Slide 2');
    expect(fixture.save.mock.calls.at(-1)![0]).toMatchObject({ markers: [{ slideId: 'slide-2' }] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove marker' })); });
    expect(fixture.save.mock.calls.at(-1)![0]).toMatchObject({ enabled: false, markers: [] });
  });

  it('drives video controls and handles missing or invalid duration', () => {
    const { rerender } = render(<VideoTransportControls />);
    expect(screen.getByText('Video clip')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Previous|Next/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mute video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Loop video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop video' }));
    scrub('Video scrubber');
    expect(fixture.video.togglePlayback).toHaveBeenCalledOnce();
    expect(fixture.video.toggleMuted).toHaveBeenCalledOnce();
    expect(fixture.video.toggleLoop).toHaveBeenCalledOnce();
    expect(fixture.clearLayer).toHaveBeenCalledWith('video');
    expect(fixture.video.pause).toHaveBeenCalledOnce();
    expect(fixture.video.seekTo).toHaveBeenCalledWith(10);
    expect(fixture.video.play).toHaveBeenCalledOnce();
    fixture.videoArmed = false;
    fixture.duration = Infinity;
    fixture.filmstrip = 'unavailable';
    rerender(<VideoTransportControls />);
    expect(screen.getByText('No video')).toBeTruthy();
    expect(screen.getByText('0:00 / 0:00')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Stop video' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Loop video' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('slider', { name: 'Video scrubber' }).hasAttribute('disabled')).toBe(true);
  });

  it('disables audio actions when no asset is armed', () => {
    fixture.audioArmed = false;
    fixture.playing = false;
    fixture.duration = NaN;
    render(<AudioTransportControls />);
    expect(screen.getByText('0:00 / 0:00')).toBeTruthy();
    expect(screen.getByText('No audio')).toBeTruthy();
    for (const name of ['Play', 'Stop audio', 'Sync', 'Mute audio', 'Add marker', 'More']) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
    expect(screen.getByRole('button', { name: 'Loop audio' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('slider', { name: 'Audio volume' }).hasAttribute('disabled')).toBe(true);
  });

  it('attaches slides from More, then syncs, stops and follows again', async () => {
    const { rerender } = render(<AudioTransportControls />);
    const sync = () => screen.getByRole('button', { name: /^Sync(ed)?$/ });
    expect(sync().hasAttribute('disabled')).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add marker' })); });
    expect(fixture.save).toHaveBeenCalledOnce();
    expect(sync().hasAttribute('disabled')).toBe(true);
    await openMore();
    expect(screen.getByRole('menuitem', { name: 'Detach' }).getAttribute('aria-disabled')).toBe('true');
    await act(async () => { fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Song title' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ itemRef: { type: 'lyric', id: 'song' } }));
    expect(sync().textContent).toBe('Sync');
    await act(async () => { fireEvent.click(sync()); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
    expect(sync().textContent).toBe('Synced');
    expect(sync().getAttribute('aria-pressed')).toBe('true');

    fixture.suspended = true;
    rerender(<AudioTransportControls />);
    expect(sync().textContent).toBe('Sync');
    fireEvent.click(sync());
    expect(fixture.resume).toHaveBeenCalledOnce();

    fixture.suspended = false;
    rerender(<AudioTransportControls />);
    await act(async () => { fireEvent.click(sync()); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('edits marker time and slide assignments from the waveform, then removes the marker', async () => {
    fixture.schedules = [{
      id: 'audio:audio', kind: 'audio-sync', audioAssetId: 'audio',
      itemRef: { type: 'lyric', id: 'song' }, enabled: true,
      markers: [{ id: 'marker', timeMs: 3000, slideId: 'slide' }],
    }];
    render(<AudioTransportControls />);
    fireEvent.click(screen.getByRole('button', { name: /Marker 1, 0:03, Slide 1/ }));
    const time = screen.getByLabelText('Marker 1 time in seconds');
    fireEvent.change(time, { target: { value: '' } });
    fireEvent.blur(time);
    expect((time as HTMLInputElement).value).toBe('3');
    await act(async () => { fireEvent.change(time, { target: { value: '5.25' } }); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({
      markers: [{ id: 'marker', timeMs: 5250, slideId: 'slide' }],
    }));
    fireEvent.keyDown(time, { key: 'Enter' });
    await chooseSlide('Marker 1 slide', 'Slide 2');
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({
      markers: [{ id: 'marker', timeMs: 5250, slideId: 'slide-2' }],
    }));
    expect(screen.queryByRole('button', { name: 'Seek to marker' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove marker' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false, markers: [] }));
  });

  it('handles stale bindings, detaching and deleting markers', async () => {
    fixture.schedules = [{
      id: 'audio:audio', kind: 'audio-sync', audioAssetId: 'audio',
      itemRef: { type: 'lyric', id: 'deleted' }, enabled: false,
      markers: [{ id: 'marker', timeMs: 1000, slideId: null }],
    }];
    render(<AudioTransportControls />);
    expect(screen.getByRole('button', { name: 'Sync' }).hasAttribute('disabled')).toBe(true);
    await openMore();
    expect(screen.getByRole('menuitemcheckbox', { name: 'Song title' }).getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Detach' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({
      enabled: false, itemRef: null, markers: [{ id: 'marker', timeMs: 1000, slideId: null }],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete markers' })); });
    expect(fixture.remove).toHaveBeenCalledWith('audio:audio');
  });

  it('moves the time under the track and folds the volume into the speaker button when narrow', async () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 344 });
    try {
      render(<AudioTransportControls />);
      expect(screen.queryByText('0:03 / 0:20')).toBeNull();
      expect(screen.getByText('0:03')).toBeTruthy();
      expect(screen.getByText('0:20')).toBeTruthy();
      expect(screen.queryByRole('slider', { name: 'Audio volume' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Audio sound' }));
      expect((await screen.findByRole('slider', { name: 'Audio volume' })).getAttribute('aria-valuetext')).toBe('43%');
      fireEvent.click(screen.getByRole('button', { name: 'Mute audio' }));
      expect(fixture.audio.toggleMuted).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
    }
  });

  it('shows preview loading and unavailable states and changes volume', () => {
    fixture.filmstrip = 'loading';
    fixture.playing = false;
    const { rerender } = render(<VideoTransportControls />);
    expect(screen.getByText('Loading preview…')).toBeTruthy();
    fireEvent.change(screen.getByRole('slider', { name: 'Video volume' }), { target: { value: '75' } });
    expect(fixture.video.setVolume).toHaveBeenCalledWith(0.75);
    scrub('Video scrubber');
    expect(fixture.video.pause).not.toHaveBeenCalled();
    expect(fixture.video.play).not.toHaveBeenCalled();
    fixture.filmstrip = 'unavailable';
    rerender(<VideoTransportControls />);
    expect(screen.getByText('Preview unavailable')).toBeTruthy();
  });

});
