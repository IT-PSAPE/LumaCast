import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SourceProperties, type SourcePropertiesProps } from '../../../../packages/stream-studio/src/docks/source-properties';
import type { StreamProject, StreamSource } from '@lumacast/stream-model';

// The public capture entry also exports its runtime hook. These controls use
// its pure device helpers and must not construct a Web Audio engine.
vi.mock('../../../../packages/stream-studio/src/audio/audio-mixer', () => ({
  AudioMixerEngine: vi.fn(() => { throw new Error('Source properties must not construct an audio engine'); }),
}));

afterEach(() => { cleanup(); window.localStorage.clear(); });

function mediaSource(): StreamSource {
  return {
    id: 'media-1',
    name: 'Clip',
    kind: 'media',
    mediaKind: 'audio',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 },
  };
}

function playbackSources(): StreamSource[] {
  const transform = { x: 0, y: 0, width: 100, height: 100 };
  const common = { visible: true, muted: false, volume: 1, transform };
  return [
    mediaSource(),
    { id: 'browser-1', name: 'Browser', kind: 'browser', ...common, url: 'https://example.com' },
    { id: 'slideshow-1', name: 'Slideshow', kind: 'slideshow', ...common, slideshowImages: [{ assetId: '00000000-0000-4000-8000-000000000021', assetExtension: 'png', name: 'Slide' }] },
    { id: 'presentation-1', name: 'Presentation', kind: 'presentation', ...common, presentationSlides: [{ assetId: '00000000-0000-4000-8000-000000000022', assetExtension: 'png', name: 'Slide' }] },
  ];
}

function renderProperties(playbackInProgram: boolean, source: StreamSource = mediaSource()) {
  const onTogglePlayback = vi.fn();
  const onRestartPlayback = vi.fn();
  const onStopPlayback = vi.fn();
  const onUpdateCameraAudioSettings = vi.fn();
  const onToggleDesktopCaptureAudio = vi.fn();
  const onOpenCapturePicker = vi.fn();
  const onUpdateSource = vi.fn<SourcePropertiesProps['onUpdateSource']>();
  const onUpdateSourceTransform = vi.fn<SourcePropertiesProps['onUpdateSourceTransform']>();
  const noOp = vi.fn();
  const props: SourcePropertiesProps = {
    source,
    project: { output: { baseWidth: 1920, baseHeight: 1080 }, scenes: [], studioMode: false } as unknown as StreamProject,
    activeSceneId: 'scene-1',
    referenceableScenes: [],
    platform: 'win32',
    working: false,
    desktopAudioMode: 'unavailable',
    inputDeviceOptions: { camera: [], microphone: [{ deviceId: 'mic-1', label: 'Webcam Microphone' }] },
    runtimesSnapshot: new Map(),
    mediaElements: new Map([['media-1', {} as HTMLMediaElement]]),
    mediaPlaybackStates: { 'media-1': { paused: false, ended: false } },
    playbackInProgram,
    textStyle: null,
    filters: { brightness: 100, contrast: 100, saturation: 100, opacity: 100, blur: 0 },
    crop: { top: 0, right: 0, bottom: 0, left: 0 },
    chromaKey: { enabled: false, keyColor: '#00ff00', similarity: 0, smoothness: 0 },
    hasAudioMeter: false,
    onRemove: noOp,
    onUpdateSource,
    onUpdateTextStyle: noOp,
    onSwitchInputDevice: noOp,
    onUpdateCameraAudioSettings,
    onToggleDesktopCaptureAudio,
    onUpdateCameraCaptureSettings: noOp,
    onAddSystemAudioCapture: noOp,
    onOpenApplicationAudioPicker: noOp,
    onOpenCapturePicker,
    onUpdateCaptureCursorMode: noOp,
    onUpdateSourceTransform,
    onFitSource: noOp,
    onCenterSource: noOp,
    onResetTransform: noOp,
    onTogglePlayback,
    onRestartPlayback,
    onStopPlayback,
    onMoveSlideshowImage: noOp,
    onRemoveSlideshowImage: noOp,
    onAddSlideshowImage: noOp,
    onUpdateBrowserAudio: noOp,
    onUpdateSourceSettings: noOp,
    onUpdateSourceMonitoring: noOp,
    onUpdateSourceAudioTrack: noOp,
    onUpdateSourceAudioFilters: noOp,
    onUpdateSourceFilters: noOp,
    onUpdateSourceCrop: noOp,
    onUpdateSourceChromaKey: noOp,
  };
  render(<SourceProperties {...props} />);
  return { onTogglePlayback, onRestartPlayback, onStopPlayback, onUpdateCameraAudioSettings, onToggleDesktopCaptureAudio, onOpenCapturePicker, onUpdateSource, onUpdateSourceTransform, source };
}

function transformSource(locked = false): StreamSource {
  return {
    id: 'camera-1', name: 'Camera', kind: 'camera', visible: true, muted: false, volume: 1,
    locked, transform: { x: 960, y: 270, width: 960, height: 540 },
  };
}

describe('SourceProperties media playback', () => {
  it('disables on-air playback controls for a Preview-only resource', () => {
    const handlers = renderProperties(false);

    expect(screen.getByText('Starts in Program')).toBeInTheDocument();
    const controls = ['Pause', 'Restart', 'Stop'].map((name) => screen.getByRole('button', { name }));
    expect(controls.every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(handlers.onTogglePlayback).not.toHaveBeenCalled();
    expect(handlers.onRestartPlayback).not.toHaveBeenCalled();
    expect(handlers.onStopPlayback).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Reset when entering Program' })).toBeInTheDocument();
  });

  it('keeps playback controls available for the Program resource', () => {
    const { onRestartPlayback } = renderProperties(true);

    expect(screen.getByText('Program playback')).toBeInTheDocument();
    const restart = screen.getByRole('button', { name: 'Restart' });
    expect(restart).toBeEnabled();
    fireEvent.click(restart);
    expect(onRestartPlayback).toHaveBeenCalledWith('media-1');
  });

  it.each(['video', 'audio'] as const)('shows the $mediaKind monitoring default before a meter is populated', (mediaKind) => {
    renderProperties(false, { ...mediaSource(), mediaKind });
    expect(screen.getByRole('combobox', { name: 'Monitoring' })).toHaveTextContent('Monitor and Output');
  });

  it('preserves an explicit Off monitoring selection', () => {
    renderProperties(false, { ...mediaSource(), audioMonitoring: 'off' });

    expect(screen.getByRole('combobox', { name: 'Monitoring' })).toHaveTextContent('Off');
  });

  it.each(playbackSources())('defaults the Program reset option off and updates the selected $kind source', (source) => {
    const { onUpdateSource } = renderProperties(false, source);
    const reset = screen.getByRole('checkbox', { name: 'Reset when entering Program' });

    expect(reset).not.toBeChecked();
    fireEvent.click(reset);

    const [sourceId, update] = onUpdateSource.mock.calls[0]!;
    expect(sourceId).toBe(source.id);
    expect(update(source)).toEqual({ ...source, restartPlaybackWhenActive: true });
  });

  it.each(playbackSources())('reflects an explicit Program reset option on $kind sources', (source) => {
    source.restartPlaybackWhenActive = true;
    renderProperties(false, source);

    expect(screen.getByRole('checkbox', { name: 'Reset when entering Program' })).toBeChecked();
  });
});

describe('SourceProperties transform', () => {
  it('keeps transform visible with a canvas-relative placement preview and keyboard nudging', () => {
    const { onUpdateSourceTransform } = renderProperties(false, transformSource());
    const preview = screen.getByRole('group', { name: /Canvas placement for Camera/ });
    const placement = preview.querySelector('.source-transform-preview-box');

    expect(screen.getByRole('heading', { name: 'Transform' })).toBeInTheDocument();
    expect(preview).toHaveAttribute('aria-disabled', 'false');
    expect(preview).toHaveAttribute('tabindex', '0');
    expect(placement).toHaveStyle({ left: '50%', top: '25%', width: '50%', height: '50%' });

    fireEvent.keyDown(preview, { key: 'ArrowRight', shiftKey: true });
    expect(onUpdateSourceTransform).toHaveBeenNthCalledWith(1, 'camera-1', 'x', '970');
    expect(onUpdateSourceTransform).toHaveBeenNthCalledWith(2, 'camera-1', 'y', '270');
  });

  it('lets the canvas preview drag reposition the selected source', () => {
    const { onUpdateSourceTransform } = renderProperties(false, transformSource());
    const preview = screen.getByRole('group', { name: /Canvas placement for Camera/ });
    const setPointerCapture = vi.fn();
    Object.defineProperty(preview, 'setPointerCapture', { configurable: true, value: setPointerCapture });
    vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(preview, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(preview, { pointerId: 1, clientX: 50, clientY: 35 });
    fireEvent.pointerUp(preview, { pointerId: 1 });

    expect(setPointerCapture).toHaveBeenCalledWith(1);
    expect(onUpdateSourceTransform).toHaveBeenNthCalledWith(1, 'camera-1', 'x', '1344');
    expect(onUpdateSourceTransform).toHaveBeenNthCalledWith(2, 'camera-1', 'y', '540');
  });

  it('shows a locked transform preview and disables numeric and quick transform controls', () => {
    renderProperties(false, transformSource(true));
    expect(screen.getByRole('group', { name: /Canvas placement for Camera/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('spinbutton', { name: 'Position X' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fit to Canvas' })).toBeDisabled();
  });
});

describe('SourceProperties sections', () => {
  const heading = (name: string) => screen.getByRole('button', { name });

  it('lists every group of settings as one flat run of titles', () => {
    renderProperties(false, { ...mediaSource(), mediaKind: 'video' });
    expect(screen.getAllByRole('heading').map((node) => node.textContent)).toEqual([
      'Transform', 'Crop', 'Playback', 'Audio', 'Audio tracks', 'Audio filters', 'Color correction', 'Chroma key',
    ]);
  });

  it('opens and closes a section from its title and remembers it for the next source', () => {
    renderProperties(false, transformSource());
    expect(heading('Crop')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('spinbutton', { name: 'Top' })).not.toBeInTheDocument();
    fireEvent.click(heading('Crop'));
    fireEvent.click(heading('Transform'));
    expect(screen.getByRole('spinbutton', { name: 'Top' })).toBeInTheDocument();
    cleanup();

    renderProperties(false, { ...transformSource(), id: 'camera-2', name: 'Second camera' });
    expect(heading('Crop')).toHaveAttribute('aria-expanded', 'true');
    expect(heading('Transform')).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the settings of an audio filter only while it is on', () => {
    renderProperties(false, { ...mediaSource(), audioFilters: { ...mediaSource().audioFilters, noiseGate: true } as StreamSource['audioFilters'] });
    fireEvent.click(heading('Audio filters'));
    expect(screen.getByRole('slider', { name: 'Gate opens' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Compressor' })).not.toBeChecked();
    expect(screen.queryByRole('slider', { name: 'Threshold' })).not.toBeInTheDocument();
  });
});

describe('SourceProperties camera audio', () => {
  it('exposes an explicit audio input and updates the audio toggle without choosing a default microphone', () => {
    const source: StreamSource = {
      id: 'camera-1', name: 'Webcam', kind: 'camera', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 320, height: 240 }, captureAudioEnabled: true,
    };
    const handlers = renderProperties(false, source);
    expect(screen.getByRole('combobox', { name: 'Audio input' })).toBeInTheDocument();
    expect(screen.getByText('Select an audio input')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Capture audio' }));
    expect(handlers.onUpdateCameraAudioSettings).toHaveBeenCalledWith(source, { captureAudioEnabled: false, audioDeviceId: undefined });
  });

  it('shows window audio as unavailable and does not offer a way to rebind it', () => {
    const source: StreamSource = {
      id: 'window-1', name: 'Window', kind: 'window', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 320, height: 240 }, captureAudioEnabled: false,
    };
    const handlers = renderProperties(false, source);
    const toggle = screen.getByRole('checkbox', { name: 'Capture audio' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Window-only audio is unavailable. Use a Browser source for isolated page audio.')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(handlers.onToggleDesktopCaptureAudio).not.toHaveBeenCalled();
    expect(handlers.onOpenCapturePicker).not.toHaveBeenCalled();
  });

  it('suppresses legacy application audio settings on window sources', () => {
    const source = {
      id: 'window-1', name: 'Window', kind: 'window', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 320, height: 240 }, captureAudioEnabled: true,
      captureAudioMode: 'application', captureAudioApplicationPath: 'C:\\Program Files\\Editor\\Editor.exe',
    } as StreamSource;
    const handlers = renderProperties(false, source);

    expect(screen.getByRole('checkbox', { name: 'Capture audio' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Capture audio' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('Editor.exe')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change audio' })).not.toBeInTheDocument();
    expect(handlers.onToggleDesktopCaptureAudio).not.toHaveBeenCalled();
    expect(handlers.onOpenCapturePicker).not.toHaveBeenCalled();
  });

  it('suppresses legacy system audio settings on window sources', () => {
    const source = {
      id: 'window-1', name: 'Window', kind: 'window', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 320, height: 240 }, captureAudioEnabled: true,
      captureAudioMode: 'system',
    } as StreamSource;
    renderProperties(false, source);

    expect(screen.getByRole('checkbox', { name: 'Capture audio' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Capture audio' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Window-only audio is unavailable. Use a Browser source for isolated page audio.')).toBeInTheDocument();
  });
});
