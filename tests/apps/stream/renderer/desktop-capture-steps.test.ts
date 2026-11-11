import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireDesktopStream, audioOnlyStream, buildDesktopCaptureSource, desktopAudioSelectionError, desktopBindingPatch,
  desktopCaptureAudioFields, resolveDesktopAudioSelection, videoOnlyStream,
} from '../../../../apps/stream/renderer/features/capture/desktop-capture-steps';
import {
  attachedRuntimeStatus, hasStreamEnded, isCameraAudioUpgrade, shouldDiscardIncomingStream, stripWindowStreamAudio,
} from '../../../../apps/stream/renderer/features/capture/runtime-attach-steps';
import { createDefaultProject, type DesktopSourceOption, type StreamSource } from '../../../../apps/stream/shared/desktop-api';
import { createSource } from '../../../../apps/stream/renderer/shared/source-factory';

const output = createDefaultProject().output;
const option = (kind: 'screen' | 'window', id = 'screen:1'): DesktopSourceOption => ({ id, name: 'Main', kind, thumbnail: '' } as DesktopSourceOption);

function track(kind: 'audio' | 'video', readyState: 'live' | 'ended' = 'live') {
  const t = { kind, readyState, stop: vi.fn(() => { t.readyState = 'ended'; }), clone: vi.fn(() => track(kind, t.readyState)) };
  return t as unknown as MediaStreamTrack & { stop: ReturnType<typeof vi.fn> };
}
function stream(...tracks: MediaStreamTrack[]): MediaStream {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  } as unknown as MediaStream;
}

const originalMediaStream = globalThis.MediaStream;
afterEach(() => {
  globalThis.MediaStream = originalMediaStream;
  vi.unstubAllGlobals();
});
function stubMediaStream() {
  globalThis.MediaStream = class { constructor(public tracks: MediaStreamTrack[]) {} getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
    getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); } } as unknown as typeof MediaStream;
}

describe('desktop audio selection', () => {
  it('forces audio off for window captures and audio pickers, and flags a requested window audio', () => {
    expect(resolveDesktopAudioSelection('screen', 'screen', 'system', null)).toEqual({ isWindowCapture: false, unsupportedWindowAudioRequested: false, selectedAudioMode: 'system' });
    expect(resolveDesktopAudioSelection('window', 'window', 'application', null)).toEqual({ isWindowCapture: true, unsupportedWindowAudioRequested: true, selectedAudioMode: 'off' });
    expect(resolveDesktopAudioSelection('screen', 'window', 'off', null)).toMatchObject({ isWindowCapture: true, unsupportedWindowAudioRequested: false });
    expect(resolveDesktopAudioSelection('audio', 'screen', 'system', null).selectedAudioMode).toBe('off');
  });

  it('reports the blocking reason for unavailable audio modes', () => {
    const support = { system: false, application: true };
    expect(desktopAudioSelectionError('system', null, support)).toBe('System audio capture is unavailable on this platform.');
    expect(desktopAudioSelectionError('application', null, support)).toBe('Select an application before starting capture with application audio.');
    expect(desktopAudioSelectionError('application', { pid: 1, name: 'x', path: '/x' } as never, support)).toBeNull();
    expect(desktopAudioSelectionError('off', null, { system: false, application: false })).toBeNull();
  });

  it('maps a mode to the persisted audio fields', () => {
    expect(desktopCaptureAudioFields('off', null)).toEqual({ captureAudioEnabled: false, captureAudioMode: undefined, captureAudioApplicationPath: undefined });
    expect(desktopCaptureAudioFields('application', { pid: 1, name: 'x', path: '/x' } as never)).toEqual({ captureAudioEnabled: true, captureAudioMode: 'application', captureAudioApplicationPath: '/x' });
  });
});

describe('desktopBindingPatch', () => {
  it('carries the binding fields of display/window sources and only the id otherwise', () => {
    const display = createSource('display', output, 'D', { captureId: 'a', captureBindingId: 'b1', cursorMode: 'always' });
    expect(desktopBindingPatch(display, 'screen:9')).toMatchObject({ captureId: 'screen:9', captureBindingId: 'b1', cursorMode: 'always' });
    expect(desktopBindingPatch(createSource('desktop-audio', output), 'x')).toEqual({ captureId: 'x' });
  });
});

describe('buildDesktopCaptureSource', () => {
  const base = { output, cursorMode: 'motion' as const, audioMode: 'off' as const, application: null, option: option('screen') };

  it('creates a new display or window source for a fresh pick', () => {
    const display = buildDesktopCaptureSource({ ...base, pickerKind: 'screen', isReconnect: false, reconnectSource: null });
    expect(display).toMatchObject({ kind: 'display', captureId: 'screen:1', name: 'Main', captureAudioEnabled: false });
    expect(buildDesktopCaptureSource({ ...base, option: option('window', 'window:2'), pickerKind: 'window', isReconnect: false, reconnectSource: null }).kind).toBe('window');
  });

  it('rebinds an existing source and throws when the reconnect target vanished', () => {
    const existing = createSource('display', output, 'Old', { captureId: 'screen:0' });
    const rebound = buildDesktopCaptureSource({ ...base, pickerKind: 'screen', isReconnect: true, reconnectSource: existing });
    expect(rebound).toMatchObject({ id: existing.id, captureId: 'screen:1' });
    expect(() => buildDesktopCaptureSource({ ...base, pickerKind: 'screen', isReconnect: true, reconnectSource: null })).toThrow('The capture source is no longer available.');
    expect(() => buildDesktopCaptureSource({ ...base, pickerKind: 'audio', isReconnect: true, reconnectSource: undefined })).toThrow('The desktop audio source is no longer available.');
  });

  it('builds desktop audio sources for the audio picker', () => {
    expect(buildDesktopCaptureSource({ ...base, pickerKind: 'audio', isReconnect: false, reconnectSource: null })).toMatchObject({ kind: 'desktop-audio', name: 'Desktop Audio', captureId: 'screen:1' });
    const existing: StreamSource = createSource('desktop-audio', output, 'Mine', { captureId: 'old' });
    expect(buildDesktopCaptureSource({ ...base, pickerKind: 'audio', isReconnect: true, reconnectSource: existing })).toMatchObject({ id: existing.id, captureId: 'screen:1' });
  });
});

describe('stream shaping', () => {
  it('videoOnlyStream stops audio tracks and keeps video; leaves audio-free streams alone', () => {
    stubMediaStream();
    const v = track('video'); const a = track('audio');
    const shaped = videoOnlyStream(stream(v, a));
    expect(shaped.getTracks()).toEqual([v]);
    expect(a.stop).toHaveBeenCalled();
    const plain = stream(v);
    expect(videoOnlyStream(plain)).toBe(plain);
  });

  it('audioOnlyStream stops video, keeps audio, and throws without audio', () => {
    stubMediaStream();
    const v = track('video'); const a = track('audio');
    expect(audioOnlyStream(stream(v, a)).getTracks()).toEqual([a]);
    expect(v.stop).toHaveBeenCalled();
    expect(() => audioOnlyStream(stream(track('video')))).toThrow('The system did not provide a desktop audio track.');
  });
});

describe('acquireDesktopStream', () => {
  function stubDisplayMedia(result: MediaStream) {
    const getDisplayMedia = vi.fn().mockResolvedValue(result);
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    return getDisplayMedia;
  }
  const request = (over: Record<string, unknown> = {}) => ({
    option: option('screen'), pickerKind: 'screen' as const, captureAudio: false, frameRate: 30, cursorMode: 'motion' as const,
    prepare: vi.fn().mockResolvedValue(undefined), isCancelled: () => false, ...over,
  });

  it('requests media before preparing main and uses a 1fps video for audio pickers', async () => {
    const result = stream(track('video'));
    const getDisplayMedia = stubDisplayMedia(result);
    const prepare = vi.fn().mockResolvedValue(undefined);
    await expect(acquireDesktopStream(request({ prepare, pickerKind: 'audio', captureAudio: true }))).resolves.toBe(result);
    expect(prepare).toHaveBeenCalledWith('screen:1', true);
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: { frameRate: { ideal: 1, max: 1 }, cursor: 'motion' }, audio: true });
  });

  it('cancels (and stops the acquired tracks) when the workspace changed in flight', async () => {
    const v = track('video');
    stubDisplayMedia(stream(v));
    await expect(acquireDesktopStream(request({ isCancelled: () => true }))).rejects.toMatchObject({ name: 'CaptureOperationCancelled' });
    const v2 = track('video');
    let cancelled = false;
    stubDisplayMedia(stream(v2));
    await expect(acquireDesktopStream(request({ prepare: async () => { cancelled = false; }, isCancelled: () => { const was = cancelled; cancelled = true; return was; } }))).rejects.toMatchObject({ name: 'CaptureOperationCancelled' });
    expect(v2.stop).toHaveBeenCalled();
  });
});

describe('runtime attach steps', () => {
  it('hasStreamEnded needs tracks and all of them ended', () => {
    expect(hasStreamEnded(stream())).toBe(false);
    expect(hasStreamEnded(stream(track('video', 'ended'), track('audio')))).toBe(false);
    expect(hasStreamEnded(stream(track('video', 'ended'), track('audio', 'ended')))).toBe(true);
  });

  it('stripWindowStreamAudio only touches window sources with live audio', () => {
    stubMediaStream();
    const win = createSource('window', output);
    const v = track('video'); const a = track('audio');
    const result = stripWindowStreamAudio(win, stream(v, a), undefined);
    expect(result.suppressed).toBe(true);
    expect(result.stream.getTracks()).toEqual([v]);
    expect(a.stop).toHaveBeenCalled();
    const plain = stream(v);
    expect(stripWindowStreamAudio(win, plain, undefined)).toEqual({ stream: plain, suppressed: false });
    const withAudio = stream(v, track('audio'));
    expect(stripWindowStreamAudio(createSource('display', output), withAudio, undefined)).toEqual({ stream: withAudio, suppressed: false });
  });

  it('stripWindowStreamAudio clones video tracks still owned by the existing runtime', () => {
    stubMediaStream();
    const win = createSource('window', output);
    const v = track('video');
    const result = stripWindowStreamAudio(win, stream(v, track('audio')), stream(v));
    expect(v.clone).toHaveBeenCalled();
    expect(result.stream.getTracks()).not.toContain(v);
  });

  it('detects a camera audio upgrade', () => {
    const cam = createSource('camera', output, 'Cam', { captureAudioEnabled: true });
    expect(isCameraAudioUpgrade(cam, stream(track('video')), stream(track('video'), track('audio')))).toBe(true);
    expect(isCameraAudioUpgrade(cam, stream(track('video'), track('audio')), stream(track('video'), track('audio')))).toBe(false);
    expect(isCameraAudioUpgrade(cam, undefined, stream(track('video'), track('audio')))).toBe(false);
    expect(isCameraAudioUpgrade({ ...cam, captureAudioEnabled: false }, stream(track('video')), stream(track('video'), track('audio')))).toBe(false);
  });

  it('discards a duplicate stream only when a different runtime is still alive', () => {
    const incoming = stream(track('video'));
    const alive = stream(track('video'));
    const base = { preserveNativeAudioInput: false, cameraAudioUpgrade: false, existingWindowAudio: false, existing: alive, stream: incoming };
    expect(shouldDiscardIncomingStream(base)).toBe(true);
    expect(shouldDiscardIncomingStream({ ...base, existing: undefined })).toBe(false);
    expect(shouldDiscardIncomingStream({ ...base, existing: incoming })).toBe(false);
    expect(shouldDiscardIncomingStream({ ...base, existing: stream(track('video', 'ended')) })).toBe(false);
    expect(shouldDiscardIncomingStream({ ...base, preserveNativeAudioInput: true })).toBe(false);
    expect(shouldDiscardIncomingStream({ ...base, cameraAudioUpgrade: true })).toBe(false);
    expect(shouldDiscardIncomingStream({ ...base, existingWindowAudio: true })).toBe(false);
  });

  it('reports ready or a window-audio warning', () => {
    expect(attachedRuntimeStatus(false)).toEqual({ state: 'ready' });
    expect(attachedRuntimeStatus(true)).toMatchObject({ state: 'warning', message: expect.stringContaining('Video capture is still active.') });
  });
});
