import { retainDesktopAudioTracks } from './desktop-audio-capture';
import { bindDesktopCaptureSource } from './desktop-capture-binding';
import { captureTargetForOption, hasWindowCaptureAudioIntent, type CaptureAudioMode } from '@lumacast/stream-model';
import type { AudioApplicationOption, CaptureCursorMode, DesktopSourceOption, StreamProject, StreamSource } from '@lumacast/stream-model';
import { createSource } from '../../shared/source-factory';
import { CaptureOperationCancelled } from './capture-support';
import { adjustGrantedDesktopFrameRate, desktopVideoConstraints, rememberDesktopFrameRate } from './desktop-frame-rate';

/** Pure and narrowly scoped steps of the "add / reconnect desktop capture" flow, kept apart from React state. */
export type PickerKind = 'screen' | 'window' | 'audio';

export interface DesktopAudioSelection {
  isWindowCapture: boolean;
  unsupportedWindowAudioRequested: boolean;
  selectedAudioMode: CaptureAudioMode;
}

/** Window capture never carries audio; audio-only pickers never pick capture audio either. */
export function resolveDesktopAudioSelection(
  pickerKind: PickerKind,
  optionKind: DesktopSourceOption['kind'],
  captureAudioMode: CaptureAudioMode,
  reconnectSource: StreamSource | null | undefined,
): DesktopAudioSelection {
  const isWindowCapture = pickerKind === 'window' || (pickerKind === 'screen' && optionKind === 'window');
  const unsupportedWindowAudioRequested = isWindowCapture
    && (captureAudioMode !== 'off' || (reconnectSource?.kind === 'window' && hasWindowCaptureAudioIntent(reconnectSource)));
  return {
    isWindowCapture,
    unsupportedWindowAudioRequested,
    selectedAudioMode: pickerKind === 'audio' || isWindowCapture ? 'off' : captureAudioMode,
  };
}

/** The user-facing reason the chosen audio mode cannot start, or null. */
export function desktopAudioSelectionError(
  mode: CaptureAudioMode,
  application: AudioApplicationOption | null,
  support: { system: boolean; application: boolean },
): string | null {
  if (mode === 'system' && !support.system) return 'System audio capture is unavailable on this platform.';
  if (mode === 'application' && (!support.application || !application)) return 'Select an application before starting capture with application audio.';
  return null;
}

export function desktopCaptureAudioFields(mode: CaptureAudioMode, application: AudioApplicationOption | null) {
  return {
    captureAudioEnabled: mode !== 'off',
    captureAudioMode: mode === 'off' ? undefined : mode,
    captureAudioApplicationPath: mode === 'application' ? application?.path : undefined,
  };
}

/** The persisted capture-binding fields of a display/window source, as an update patch for its origin source. */
export function desktopBindingPatch(source: StreamSource, captureId: string): Partial<StreamSource> {
  if (source.kind !== 'display' && source.kind !== 'window') return { captureId };
  return {
    captureId,
    captureBindingId: source.captureBindingId,
    captureTarget: source.captureTarget,
    cursorMode: source.cursorMode,
    captureAudioEnabled: source.captureAudioEnabled,
    captureAudioMode: source.captureAudioMode,
    captureAudioApplicationPath: source.captureAudioApplicationPath,
  };
}

export interface DesktopCaptureSourceRequest {
  pickerKind: PickerKind;
  option: DesktopSourceOption;
  output: StreamProject['output'];
  cursorMode: CaptureCursorMode;
  audioMode: CaptureAudioMode;
  application: AudioApplicationOption | null;
  /** True when the picker was opened to reconnect an existing source. */
  isReconnect: boolean;
  /** The existing source being reconnected (matching the picker kind), if still present. */
  reconnectSource: StreamSource | null | undefined;
}

/** Builds the source a picked capture option becomes: a reconnected one or a new one. Throws when a reconnect target vanished. */
export function buildDesktopCaptureSource(request: DesktopCaptureSourceRequest): StreamSource {
  const { pickerKind, option, output, cursorMode, audioMode, application, isReconnect, reconnectSource } = request;
  if (pickerKind === 'audio') {
    if (isReconnect && !reconnectSource) throw new Error('The desktop audio source is no longer available.');
    return reconnectSource
      ? { ...reconnectSource, captureId: option.id }
      : createSource('desktop-audio', output, 'Desktop Audio', { captureId: option.id });
  }
  const audioFields = desktopCaptureAudioFields(audioMode, application);
  if (isReconnect) {
    if (!reconnectSource) throw new Error('The capture source is no longer available.');
    return { ...bindDesktopCaptureSource(reconnectSource, option, cursorMode), ...audioFields };
  }
  return createSource(option.kind === 'screen' ? 'display' : 'window', output, option.name, {
    captureId: option.id,
    captureTarget: captureTargetForOption(option),
    cursorMode,
    ...audioFields,
  });
}

/** Drops any audio track Chromium returned for a video-only request. */
export function videoOnlyStream(stream: MediaStream): MediaStream {
  if (stream.getAudioTracks().length === 0) return stream;
  const videoTracks = stream.getVideoTracks();
  stream.getAudioTracks().forEach((track) => track.stop());
  return new MediaStream(videoTracks);
}

/** Keeps only the audio tracks of an audio-only picker stream; throws when none were provided. */
export function audioOnlyStream(stream: MediaStream): MediaStream {
  const audioTracks = retainDesktopAudioTracks(stream);
  if (audioTracks.length === 0) throw new Error('The system did not provide a desktop audio track.');
  return new MediaStream(audioTracks);
}

export interface DesktopStreamRequest {
  option: DesktopSourceOption;
  pickerKind: PickerKind;
  /** Request display loopback audio (audio pickers and Windows system audio). */
  captureAudio: boolean;
  frameRate: number;
  cursorMode: CaptureCursorMode;
  prepare: (sourceId: string, includeSystemAudio: boolean) => Promise<unknown>;
  isCancelled: () => boolean;
}

/** Requests the display media while main grants the chosen source; the request starts first so Chromium keeps the click's user gesture. */
export async function acquireDesktopStream(request: DesktopStreamRequest): Promise<MediaStream> {
  const { option, pickerKind, captureAudio, frameRate, cursorMode, prepare, isCancelled } = request;
  const rate = pickerKind === 'audio' ? 1 : frameRate;
  const mediaRequest = navigator.mediaDevices.getDisplayMedia({
    video: desktopVideoConstraints(rate, cursorMode),
    audio: captureAudio,
  });
  void mediaRequest.catch(() => undefined);
  try {
    await prepare(option.id, captureAudio);
    if (isCancelled()) throw new CaptureOperationCancelled();
    const stream = await mediaRequest;
    if (isCancelled()) throw new CaptureOperationCancelled();
    if (pickerKind !== 'audio') await adjustGrantedDesktopFrameRate(stream, rate, cursorMode, () => !isCancelled());
    if (isCancelled()) throw new CaptureOperationCancelled();
    return rememberDesktopFrameRate(stream, rate, cursorMode);
  } catch (error) {
    // Preparation can fail after Chromium has already produced a stream.
    void mediaRequest.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => undefined);
    throw error;
  }
}
