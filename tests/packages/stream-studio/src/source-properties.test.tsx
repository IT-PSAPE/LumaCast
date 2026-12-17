import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SourceProperties, type SourcePropertiesProps } from '../../../../packages/stream-studio/src/docks/source-properties';
import { MAX_SOURCE_TEXT_LENGTH, type StreamProject, type StreamSource } from '@lumacast/stream-model';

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

function renderProperties(playbackInProgram: boolean, source: StreamSource = mediaSource(), overrides: Partial<SourcePropertiesProps> = {}) {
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
  const view = render(<SourceProperties {...props} {...overrides} />);
  const rerender = (next: Partial<SourcePropertiesProps>) => view.rerender(<SourceProperties {...props} {...overrides} {...next} />);
  return { rerender, onTogglePlayback, onRestartPlayback, onStopPlayback, onUpdateCameraAudioSettings, onToggleDesktopCaptureAudio, onOpenCapturePicker, onUpdateSource, onUpdateSourceTransform, source };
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
    expect(screen.getByRole('combobox', { name: 'Monitoring' })).toHaveTextContent('Monitor and output');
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

describe('SourceProperties transform alignment', () => {
  it.each([
    ['Align left', 'x', '0'],
    ['Align center', 'x', '480'],
    ['Align right', 'x', '960'],
    ['Align top', 'y', '0'],
    ['Align middle', 'y', '270'],
    ['Align bottom', 'y', '540'],
  ])('%s moves only %s to the edge or middle of the canvas', (name, axis, value) => {
    const { onUpdateSourceTransform } = renderProperties(false, transformSource());
    fireEvent.click(screen.getByRole('button', { name }));
    expect(onUpdateSourceTransform).toHaveBeenCalledTimes(1);
    expect(onUpdateSourceTransform).toHaveBeenCalledWith('camera-1', axis, value);
  });

  it('rounds the centred position', () => {
    const source = { ...transformSource(), transform: { x: 0, y: 0, width: 101, height: 101 } };
    const { onUpdateSourceTransform } = renderProperties(false, source);
    fireEvent.click(screen.getByRole('button', { name: 'Align center' }));
    expect(onUpdateSourceTransform).toHaveBeenCalledWith('camera-1', 'x', '910');
  });

  it('disables alignment while the source is locked', () => {
    renderProperties(false, transformSource(true));
    for (const name of ['Align left', 'Align center', 'Align right', 'Align top', 'Align middle', 'Align bottom']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });
});

function textSource(opacity: number): { source: StreamSource; textStyle: NonNullable<SourcePropertiesProps['textStyle']> } {
  return {
    source: { id: 'text-1', name: 'Title', kind: 'text', text: 'Hi', visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 } },
    textStyle: {
      fontFamily: 'Arial', fontSize: 48, bold: false, italic: false, horizontalAlignment: 'left', verticalAlignment: 'top',
      outline: { enabled: false, color: '#000000', width: 2 },
      shadow: { enabled: false, color: '#000000', blur: 4, offsetX: 2, offsetY: 2 },
      background: { color: '#112233', opacity },
    } as NonNullable<SourcePropertiesProps['textStyle']>,
  };
}

describe('SourceProperties text background', () => {
  it('limits text edits to the project format maximum', () => {
    const { source, textStyle } = textSource(0);
    const { onUpdateSource } = renderProperties(false, source, { textStyle });
    const field = screen.getByRole('textbox', { name: 'Text' });
    expect(field).toHaveAttribute('maxLength', String(MAX_SOURCE_TEXT_LENGTH));

    fireEvent.change(field, { target: { value: 'x'.repeat(MAX_SOURCE_TEXT_LENGTH + 1) } });
    const [id, update] = onUpdateSource.mock.calls[0]!;
    expect(id).toBe(source.id);
    expect(update(source).text).toHaveLength(MAX_SOURCE_TEXT_LENGTH);
  });

  it('is on when the opacity is above zero, and switching off sets it to zero', () => {
    const { source, textStyle } = textSource(0.4);
    const onUpdateTextStyle = vi.fn();
    renderProperties(false, source, { textStyle, onUpdateTextStyle });
    const toggle = screen.getByRole('checkbox', { name: 'Background' });
    expect(toggle).toBeChecked();
    expect(screen.getByRole('slider', { name: 'Opacity' })).toBeInTheDocument();
    fireEvent.click(toggle);
    const [, update] = onUpdateTextStyle.mock.calls[0]!;
    expect(update(textStyle).background).toEqual({ color: '#112233', opacity: 0 });
  });

  it('is off at zero and switching on restores full opacity when none was used before', () => {
    const { source, textStyle } = textSource(0);
    const onUpdateTextStyle = vi.fn();
    renderProperties(false, source, { textStyle, onUpdateTextStyle });
    expect(screen.queryByRole('slider', { name: 'Opacity' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Background' }));
    const [, update] = onUpdateTextStyle.mock.calls[0]!;
    expect(update(textStyle).background.opacity).toBe(1);
  });

  it('restores the opacity used before switching off', () => {
    const { source, textStyle } = textSource(0.4);
    const onUpdateTextStyle = vi.fn();
    const { rerender } = renderProperties(false, source, { textStyle, onUpdateTextStyle });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Background' }));
    const off = { ...textStyle, background: { ...textStyle.background, opacity: 0 } };
    rerender({ textStyle: off });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Background' }));
    const [, update] = onUpdateTextStyle.mock.calls[1]!;
    expect(update(off).background.opacity).toBe(0.4);
  });
});

describe('SourceProperties colour correction', () => {
  it.each([
    { ...mediaSource(), id: 'mic', kind: 'microphone' },
    { ...mediaSource(), id: 'desktop', kind: 'desktop-audio' },
    { ...mediaSource(), id: 'app', kind: 'application-audio' },
    mediaSource(),
    { ...mediaSource(), id: 'group', kind: 'group' },
    { ...mediaSource(), id: 'scene', kind: 'scene' },
  ] as StreamSource[])('is left out for $kind sources', (source) => {
    renderProperties(false, source);
    expect(screen.queryByRole('heading', { name: 'Color correction' })).not.toBeInTheDocument();
  });

  it('shows Chroma key as an on/off title and its settings only while on', () => {
    renderProperties(false, transformSource(), { chromaKey: { enabled: true, keyColor: '#00ff00', similarity: 10, smoothness: 5 } });
    expect(screen.getByRole('checkbox', { name: 'Chroma key' })).toBeChecked();
    expect(screen.getByRole('slider', { name: 'Similarity' })).toBeInTheDocument();
  });
});

describe('SourceProperties slideshow images', () => {
  const images = ['Welcome', 'Service times', 'Coffee after'].map((name, index) => ({ assetId: `00000000-0000-4000-8000-00000000003${index}`, assetExtension: 'png', name }));
  const slideshow = (): StreamSource => ({ id: 'show-1', name: 'Slides', kind: 'slideshow', visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 }, slideshowImages: images });

  it('moves an image one place with the arrow keys on its handle and keeps focus on it', () => {
    const onMoveSlideshowImage = vi.fn();
    renderProperties(false, slideshow(), { onMoveSlideshowImage });
    const handle = screen.getByRole('button', { name: 'Move Service times' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(onMoveSlideshowImage).toHaveBeenLastCalledWith('show-1', 1, 2);
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(onMoveSlideshowImage).toHaveBeenLastCalledWith('show-1', 1, 0);
    expect(handle).toHaveFocus();
  });

  it('does not move the first image up or the last image down', () => {
    const onMoveSlideshowImage = vi.fn();
    renderProperties(false, slideshow(), { onMoveSlideshowImage });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Welcome' }), { key: 'ArrowUp' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Coffee after' }), { key: 'ArrowDown' });
    expect(onMoveSlideshowImage).not.toHaveBeenCalled();
  });

  it('moves an image to the gap it is dragged to', () => {
    const onMoveSlideshowImage = vi.fn();
    renderProperties(false, slideshow(), { onMoveSlideshowImage });
    const rows = screen.getAllByRole('listitem');
    rows.forEach((row, index) => vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ top: index * 30, bottom: index * 30 + 30, height: 30, left: 0, right: 100, width: 100, x: 0, y: index * 30, toJSON: () => ({}) } as DOMRect));
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Move Welcome' }), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { clientX: 5, clientY: 80 });
    fireEvent.pointerUp(window);
    expect(onMoveSlideshowImage).toHaveBeenCalledWith('show-1', 0, 2);
  });

  it('drops nothing when the system takes the pointer away mid-drag', () => {
    const onMoveSlideshowImage = vi.fn();
    renderProperties(false, slideshow(), { onMoveSlideshowImage });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Move Welcome' }), { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(window, { clientX: 5, clientY: 80 });
    fireEvent.pointerCancel(window);
    fireEvent.pointerUp(window);
    expect(onMoveSlideshowImage).not.toHaveBeenCalled();
  });

  it('removes an image and adds images from a full-width button', () => {
    const onRemoveSlideshowImage = vi.fn();
    const onAddSlideshowImage = vi.fn();
    renderProperties(false, slideshow(), { onRemoveSlideshowImage, onAddSlideshowImage });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Welcome' }));
    expect(onRemoveSlideshowImage).toHaveBeenCalledWith('show-1', 0);
    fireEvent.click(screen.getByRole('button', { name: 'Add images' }));
    expect(onAddSlideshowImage).toHaveBeenCalledWith('show-1');
    expect(screen.queryByRole('button', { name: /up$|down$/ })).not.toBeInTheDocument();
  });
});

describe('SourceProperties sections', () => {
  const heading = (name: string) => screen.getByRole('button', { name });

  it('lists every group of settings as one flat run of titles', () => {
    renderProperties(false, { ...mediaSource(), mediaKind: 'video' });
    expect(screen.getAllByRole('heading').map((node) => node.textContent)).toEqual([
      'Transform', 'Crop', 'Color correction', 'Chroma key', 'Playback', 'Audio', 'Audio tracks', 'Audio filters',
    ]);
  });

  it('opens and closes a section from its title and remembers it for the next source', () => {
    renderProperties(false, transformSource());
    expect(heading('Color correction')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('slider', { name: 'Brightness' })).not.toBeInTheDocument();
    fireEvent.click(heading('Color correction'));
    fireEvent.click(heading('Transform'));
    expect(screen.getByRole('slider', { name: 'Brightness' })).toBeInTheDocument();
    cleanup();

    renderProperties(false, { ...transformSource(), id: 'camera-2', name: 'Second camera' });
    expect(heading('Color correction')).toHaveAttribute('aria-expanded', 'true');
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
