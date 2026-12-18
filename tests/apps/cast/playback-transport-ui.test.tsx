// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSchedule } from '@lumacast/automation';
import type { ItemRef, Slide } from '@lumacast/composition';
import { AudioTransportControls } from '../../../apps/cast/renderer/features/playback/audio-transport-controls';
import { VideoTransportControls } from '../../../apps/cast/renderer/features/playback/video-transport-controls';

const fixture = vi.hoisted(() => ({
  audioArmed: true, videoArmed: true, playing: true, muted: false, loop: false,
  duration: 20, time: 3, overlay: false, suspended: false,
  waveform: 'ready' as 'loading' | 'ready' | 'unavailable',
  filmstrip: 'ready' as 'loading' | 'ready' | 'unavailable',
  schedules: [] as PlaybackSchedule[],
  audio: { pause: vi.fn(), play: vi.fn(), seekTo: vi.fn(), togglePlayback: vi.fn(), toggleMuted: vi.fn(), toggleLoop: vi.fn(), playPrevious: vi.fn(), playNext: vi.fn(), setVolume: vi.fn() },
  video: { pause: vi.fn(), play: vi.fn(), seekTo: vi.fn(), togglePlayback: vi.fn(), toggleMuted: vi.fn(), toggleLoop: vi.fn(), playPrevious: vi.fn(), playNext: vi.fn(), setVolume: vi.fn() },
  save: vi.fn(async (_schedule: PlaybackSchedule) => {}),
  remove: vi.fn(async (_id: string) => {}),
  resume: vi.fn(),
  exportText: vi.fn(async (_options: object) => {}),
}));
const slides = [{ id: 'slide' }, { id: 'slide-2' }] as Slide[];
const lyrics = [{ id: 'song', title: 'Song title' }];
const presentations: { id: string; title: string }[] = [];
const slidesForItemRef = (ref: ItemRef) => ref.id === 'song' ? slides : [];
const textElements = new Map([['slide', [{
  id: 'text', slideId: 'slide', type: 'text', x: 0, y: 0, width: 100, height: 50,
  rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
  payload: { text: 'Sing this', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
  createdAt: '', updatedAt: '',
}]]]);

vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => ({
    ...fixture.audio, currentAudioAsset: fixture.audioArmed ? { id: 'audio', name: 'Song audio', src: 'audio:ui' } : null,
    isPlaying: fixture.playing, muted: fixture.muted, loopEnabled: fixture.loop,
    duration: fixture.duration, currentTime: fixture.time, volume: 0.43, getCurrentTime: () => fixture.time,
  }),
  useVideo: () => ({
    ...fixture.video, currentVideoAsset: fixture.videoArmed ? { id: 'video', name: 'Video clip', src: 'video:ui' } : null,
    isPlaying: fixture.playing, muted: fixture.muted, loopEnabled: fixture.loop,
    duration: fixture.duration, currentTime: fixture.time, volume: 0.65,
  }),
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
  useProjectContent: () => ({ lyrics, presentations, slidesForItemRef, liveSlideElementsBySlideId: textElements }),
}));
vi.mock('../../../apps/cast/renderer/features/playback/use-audio-waveform', () => ({
  useAudioWaveform: () => ({ status: fixture.waveform, peaks: fixture.waveform === 'ready' ? [0.5, 1] : [] }),
}));
vi.mock('../../../apps/cast/renderer/features/playback/use-video-filmstrip', () => ({
  useVideoFilmstrip: () => ({ status: fixture.filmstrip, frames: fixture.filmstrip === 'ready' ? ['data:image/jpeg;base64,frame'] : [] }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { exportTextFile: fixture.exportText } }));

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
function scrub(name: string) {
  const surface = scrubSurface(name);
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {},
  });
  fireEvent.pointerDown(surface, { button: 0, buttons: 1, pointerId: 1, isPrimary: true, clientX: 50 });
  fireEvent.pointerUp(surface, { button: 0, buttons: 0, pointerId: 1, isPrimary: true, clientX: 50 });
}

describe('playback transport controls', () => {
  it('drives audio controls, pauses during scrubbing and resumes playback', () => {
    const { rerender } = render(<AudioTransportControls />);
    expect(screen.getByText('Song audio')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Audio volume' }).getAttribute('aria-valuetext')).toBe('43%');
    fireEvent.change(screen.getByRole('slider', { name: 'Audio volume' }), { target: { value: '28' } });
    expect(fixture.audio.setVolume).toHaveBeenCalledWith(0.28);
    fireEvent.click(screen.getByRole('button', { name: 'Previous track' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mute audio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Loop audio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next track' }));
    expect(fixture.audio.playPrevious).toHaveBeenCalledOnce();
    expect(fixture.audio.togglePlayback).toHaveBeenCalledOnce();
    expect(fixture.audio.toggleMuted).toHaveBeenCalledOnce();
    expect(fixture.audio.toggleLoop).toHaveBeenCalledOnce();
    expect(fixture.audio.playNext).toHaveBeenCalledOnce();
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

  it('drives video controls and handles missing or invalid duration', () => {
    const { rerender } = render(<VideoTransportControls />);
    expect(screen.getByText('Video clip')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mute video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Loop video' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next video' }));
    scrub('Video scrubber');
    expect(fixture.video.playPrevious).toHaveBeenCalledOnce();
    expect(fixture.video.togglePlayback).toHaveBeenCalledOnce();
    expect(fixture.video.toggleMuted).toHaveBeenCalledOnce();
    expect(fixture.video.toggleLoop).toHaveBeenCalledOnce();
    expect(fixture.video.playNext).toHaveBeenCalledOnce();
    expect(fixture.video.pause).toHaveBeenCalledOnce();
    expect(fixture.video.seekTo).toHaveBeenCalledWith(10);
    expect(fixture.video.play).toHaveBeenCalledOnce();
    fixture.videoArmed = false;
    fixture.duration = Infinity;
    fixture.filmstrip = 'unavailable';
    rerender(<VideoTransportControls />);
    expect(screen.getByText('No video armed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('slider', { name: 'Video scrubber' }).hasAttribute('disabled')).toBe(true);
  });

  it('disables audio actions when no asset is armed', () => {
    fixture.audioArmed = false;
    fixture.duration = NaN;
    render(<AudioTransportControls />);
    expect(screen.getByText('No audio armed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add marker (M)' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Bind item' })).toBeNull();
    expect(screen.getByRole('slider', { name: 'Audio volume' }).hasAttribute('disabled')).toBe(true);
  });

  it('binds and exports live slide text, and reports export failures', async () => {
    fixture.suspended = true;
    render(<AudioTransportControls />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume sync' }));
    expect(fixture.resume).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add marker (M)' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Bind item' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Song title' }));
    expect(screen.getByRole('button', { name: 'Bind item' }).textContent).toContain('Song title');
    fireEvent.click(screen.getByRole('button', { name: 'Export lyrics' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'CSV' })); });
    expect(fixture.exportText).toHaveBeenCalledWith(expect.objectContaining({
      suggestedName: 'Song title', extension: 'csv', filterName: 'CSV',
      text: expect.stringContaining('Sing this'),
    }));
    fixture.exportText.mockRejectedValueOnce(new Error('Permission denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Export lyrics' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'SRT' })); });
    expect(screen.getByRole('alert').textContent).toBe('Permission denied');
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
    fireEvent.click(screen.getByRole('button', { name: 'Marker 1 slide' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Slide 2' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({
      markers: [{ id: 'marker', timeMs: 5250, slideId: 'slide-2' }],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Seek to marker' }));
    expect(fixture.audio.seekTo).toHaveBeenLastCalledWith(5.25);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove marker' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false, markers: [] }));
  });

  it('handles stale bindings, sync toggles, removal and export recovery', async () => {
    fixture.schedules = [{
      id: 'audio:audio', kind: 'audio-sync', audioAssetId: 'audio',
      itemRef: { type: 'lyric', id: 'deleted' }, enabled: false,
      markers: [{ id: 'marker', timeMs: 1000, slideId: null }],
    }];
    render(<AudioTransportControls />);
    expect(screen.getByRole('button', { name: 'Bind item' }).textContent).toContain('Unknown item');
    fireEvent.click(screen.getByRole('switch', { name: 'Sync' }));
    expect(screen.getByRole('alert').textContent).toMatch(/Bind an item/);
    fireEvent.click(screen.getByRole('button', { name: 'Export lyrics' }));
    fixture.exportText.mockRejectedValueOnce('export failed');
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'LRC' })); });
    expect(fixture.exportText).toHaveBeenLastCalledWith(expect.objectContaining({
      suggestedName: 'lyrics', extension: 'lrc',
    }));
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain('Could not export lyrics.');
    fireEvent.click(screen.getByRole('button', { name: 'Bind item' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Song title' })); });
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Sync' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Bind item' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'No item' })); });
    expect(fixture.save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false, itemRef: null }));
    expect(screen.getByRole('button', { name: 'Export lyrics' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Bind item' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Remove sync' })); });
    expect(fixture.remove).toHaveBeenCalledWith('audio:audio');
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
