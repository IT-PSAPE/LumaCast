// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CAMERA_FRAME_RATE_OPTIONS } from '@lumacast/stream-model';
import { decodeSource } from '../../../packages/stream-host/src/source-decoder';
import { cameraCaptureConstraints } from '../../../packages/stream-studio/src/features/capture/camera-capture-settings';
import { acquireDesktopStream } from '../../../packages/stream-studio/src/features/capture/desktop-capture-steps';
import { createDesktopFrameRateController, desktopFrameRateForSource, rememberDesktopFrameRate } from '../../../packages/stream-studio/src/features/capture/desktop-frame-rate';
import { requestDesktopRestoreStream } from '../../../packages/stream-studio/src/features/capture/desktop-restore-stream';
import { browserFrameRateForSource } from '../../../packages/stream-studio/src/features/capture/browser-frame-rate';
import { useDesktopFrameRate } from '../../../packages/stream-studio/src/features/capture/use-desktop-frame-rate';
import { useBrowserSessions } from '../../../packages/stream-studio/src/features/capture/use-browser-sessions';
import type { StreamAPI } from '@lumacast/stream-model';
import type { RuntimeSource } from '../../../packages/stream-studio/src/source/source-runtime';
import type { CaptureCore } from '../../../packages/stream-studio/src/features/capture/capture-core';
import type { UseCaptureParams } from '../../../packages/stream-studio/src/features/capture/use-capture';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('requests the selected camera rate and preserves device defaults and saved presets', () => {
  expect(CAMERA_FRAME_RATE_OPTIONS).toContain(120);
  expect(cameraCaptureConstraints('camera', '1920x1080', 120)).toEqual({ audio: false, video: {
    deviceId: { exact: 'camera' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 120 },
  } });
  expect(cameraCaptureConstraints()).toEqual({ audio: false, video: {} });
  const source = { id: 'camera', name: 'Camera', kind: 'camera', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 }, cameraFrameRate: 120 };
  expect(decodeSource(source).cameraFrameRate).toBe(120);
  expect(() => decodeSource({ ...source, cameraFrameRate: 90 })).toThrow();
});

it('requests the selected desktop rate, using 1 FPS for an audio-only picker', async () => {
  const stream = { getVideoTracks: () => [] } as unknown as MediaStream;
  const getDisplayMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
  const prepare = vi.fn().mockResolvedValue(undefined);
  const request = { option: { id: 'screen:1' }, pickerKind: 'screen', captureAudio: false, frameRate: 120,
    cursorMode: 'motion', prepare, isCancelled: () => false } as unknown as Parameters<typeof acquireDesktopStream>[0];
  await expect(acquireDesktopStream(request)).resolves.toBe(stream);
  expect(getDisplayMedia).toHaveBeenLastCalledWith({ video: { frameRate: { ideal: 120, max: 120 }, cursor: 'motion' }, audio: false });
  await acquireDesktopStream({ ...request, pickerKind: 'audio', captureAudio: true });
  expect(getDisplayMedia).toHaveBeenLastCalledWith({ video: { frameRate: { ideal: 1, max: 1 }, cursor: 'motion' }, audio: true });
});

it('raises a lower negotiated picker rate after granting capture and keeps a usable fallback', async () => {
  const unsupported = Object.assign(new Error('Unsupported rate'), { name: 'OverconstrainedError', constraint: 'frameRate' });
  const getSettings = vi.fn().mockReturnValue({ frameRate: 30 });
  const applyConstraints = vi.fn().mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported)
    .mockResolvedValueOnce(undefined).mockResolvedValue(undefined);
  const track = { readyState: 'live', getSettings, applyConstraints } as unknown as MediaStreamTrack;
  const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
  const getDisplayMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
  const prepare = vi.fn().mockResolvedValue(undefined);
  const request = { option: { id: 'screen:1' }, pickerKind: 'screen', captureAudio: false, frameRate: 120,
    cursorMode: 'motion', prepare, isCancelled: () => false } as unknown as Parameters<typeof acquireDesktopStream>[0];
  await expect(acquireDesktopStream(request)).resolves.toBe(stream);
  expect(applyConstraints.mock.calls.map(([constraints]) => constraints.frameRate.min)).toEqual([120, 119.88, 60, 59.94, undefined]);
  expect(prepare).toHaveBeenCalledOnce();

  getSettings.mockReturnValue({ frameRate: 120 });
  applyConstraints.mockClear();
  await acquireDesktopStream(request);
  expect(applyConstraints).not.toHaveBeenCalled();
});

it('keeps the granted stream when applying a rate is unsupported', async () => {
  const applyConstraints = vi.fn().mockRejectedValue(new Error('Unsupported'));
  const track = { readyState: 'live', getSettings: () => ({ frameRate: 30 }), applyConstraints } as unknown as MediaStreamTrack;
  const stream = { getVideoTracks: () => [track] } as unknown as MediaStream;
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(stream) } });
  const request = { option: { id: 'screen:1' }, pickerKind: 'screen', captureAudio: false, frameRate: 60,
    cursorMode: 'motion', prepare: vi.fn().mockResolvedValue(undefined), isCancelled: () => false } as unknown as Parameters<typeof acquireDesktopStream>[0];
  await expect(acquireDesktopStream(request)).resolves.toBe(stream);
  expect(applyConstraints).toHaveBeenCalledOnce();
});

it('reprepares each restore attempt and falls back from 120 to 60 to an unconstrained minimum', async () => {
  const stream = { getVideoTracks: () => [] } as unknown as MediaStream;
  const prepare = vi.fn().mockResolvedValue(undefined);
  const unsupported = Object.assign(new Error('Unsupported rate'), { name: 'OverconstrainedError', constraint: 'frameRate' });
  const getUserMedia = vi.fn().mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported)
    .mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported).mockResolvedValueOnce(stream);
  await expect(requestDesktopRestoreStream({ sourceId: 'screen:1', frameRate: 120, cursorMode: 'always', includeAudio: true,
    prepare, isCurrent: () => true, getUserMedia })).resolves.toBe(stream);
  expect(prepare).toHaveBeenCalledTimes(5);
  expect(getUserMedia.mock.calls.map(([constraints]) => constraints.video.mandatory)).toEqual([
    { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:1', maxFrameRate: 120, minFrameRate: 120 },
    { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:1', maxFrameRate: 120, minFrameRate: 119.88 },
    { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:1', maxFrameRate: 120, minFrameRate: 60 },
    { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:1', maxFrameRate: 120, minFrameRate: 59.94 },
    { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:1', maxFrameRate: 120 },
  ]);
  expect(getUserMedia.mock.calls[4]![0]).toMatchObject({ video: { cursor: 'always' }, audio: { mandatory: { chromeMediaSourceId: 'screen:1' } } });
});

it('does not retry permission errors or a cancelled restore', async () => {
  const denied = new DOMException('Denied', 'NotAllowedError');
  const prepare = vi.fn().mockResolvedValue(undefined);
  const getUserMedia = vi.fn().mockRejectedValue(denied);
  const request = { sourceId: 'window:1', frameRate: 60, cursorMode: 'never' as const, includeAudio: false, prepare, getUserMedia };
  await expect(requestDesktopRestoreStream({ ...request, isCurrent: () => true })).rejects.toBe(denied);
  expect(getUserMedia).toHaveBeenCalledOnce();
  await expect(requestDesktopRestoreStream({ ...request, isCurrent: () => false })).rejects.toThrow('earlier workspace');
  expect(prepare).toHaveBeenCalledOnce();
});

it('keeps Program and outgoing capture at their committed rate while editing Preview', async () => {
  const programTrack = { readyState: 'live', applyConstraints: vi.fn().mockResolvedValue(undefined) } as unknown as MediaStreamTrack;
  const previewTrack = { readyState: 'live', applyConstraints: vi.fn().mockResolvedValue(undefined) } as unknown as MediaStreamTrack;
  const outgoingTrack = { readyState: 'live', applyConstraints: vi.fn().mockResolvedValue(undefined) } as unknown as MediaStreamTrack;
  const runtimes = { current: new Map([['program', programTrack], ['preview', previewTrack], ['outgoing', outgoingTrack]]
    .map(([id, track]) => [id, { getVideoTracks: () => [track] } as MediaStream]) as Array<[string, MediaStream]>) };
  const core = { runtimes, runtimeRevision: 1 } as unknown as CaptureCore;
  const params = { allSources: ['program', 'preview', 'outgoing'].map((id) => ({ id, kind: 'display', cursorMode: 'motion' })),
    programSourceIds: new Set(['program']), retainedSourceIds: new Set(['program', 'outgoing']),
    programProject: { output: { frameRate: 30 } }, project: { output: { frameRate: 30 } }, setActionError: vi.fn() };
  const { rerender } = renderHook(({ draftRate, programRate }) => useDesktopFrameRate(core, {
    ...params, project: { output: { frameRate: draftRate } }, programProject: { output: { frameRate: programRate } },
  } as unknown as UseCaptureParams), { initialProps: { draftRate: 30, programRate: 30 } });
  await act(async () => {});
  rerender({ draftRate: 120, programRate: 30 });
  await act(async () => {});
  expect(programTrack.applyConstraints).toHaveBeenCalledTimes(1);
  expect(outgoingTrack.applyConstraints).toHaveBeenCalledTimes(1);
  expect(previewTrack.applyConstraints).toHaveBeenLastCalledWith({ frameRate: { ideal: 120, max: 120, min: 120 }, cursor: 'motion' });
  rerender({ draftRate: 120, programRate: 60 });
  await act(async () => {});
  expect(programTrack.applyConstraints).toHaveBeenLastCalledWith({ frameRate: { ideal: 60, max: 60, min: 60 }, cursor: 'motion' });
  expect(outgoingTrack.applyConstraints).toHaveBeenCalledTimes(1);
  expect(desktopFrameRateForSource('missing', { programSourceIds: new Set(), })).toBe(30);
});

it('retains the outgoing rate for restored and shared desktop sources until the transition ends', async () => {
  const applyConstraints = vi.fn().mockResolvedValue(undefined);
  const shared = { readyState: 'live', applyConstraints } as unknown as MediaStreamTrack;
  rememberDesktopFrameRate({ getVideoTracks: () => [shared] } as unknown as MediaStream, 120, 'motion');
  const core = { runtimes: { current: new Map([['shared', { getVideoTracks: () => [shared] } as unknown as MediaStream]]) }, runtimeRevision: 1 } as unknown as CaptureCore;
  const scopes = { programSourceIds: new Set(['shared']), retainedSourceIds: new Set(['shared', 'outgoing']), outgoingSourceIds: new Set(['shared', 'outgoing']) };
  expect(desktopFrameRateForSource('outgoing', { ...scopes, programFrameRate: 30, outgoingFrameRate: 120, draftFrameRate: 60 })).toBe(120);
  expect(desktopFrameRateForSource('shared', { ...scopes, programFrameRate: 30, outgoingFrameRate: 120, draftFrameRate: 60 })).toBe(120);
  const params = { ...scopes, allSources: [{ id: 'shared', kind: 'display' }], programProject: { output: { frameRate: 30 } },
    project: { output: { frameRate: 60 } }, setActionError: vi.fn() };
  const { rerender } = renderHook(({ transition }) => useDesktopFrameRate(core, {
    ...params, outgoingSourceIds: transition ? scopes.outgoingSourceIds : new Set<string>(), outgoingFrameRate: transition ? 120 : undefined,
  } as unknown as UseCaptureParams), { initialProps: { transition: true } });
  await act(async () => {});
  expect(applyConstraints).not.toHaveBeenCalled();
  rerender({ transition: false });
  await act(async () => {});
  expect(applyConstraints).toHaveBeenCalledExactlyOnceWith({ frameRate: { ideal: 30, max: 30, min: 30 }, cursor: 'motion' });
});

it('chooses the highest browser rate only among views that use the page', () => {
  const scopes = { draftSourceIds: new Set(['preview', 'shared']), programSourceIds: new Set(['program', 'shared']),
    outgoingSourceIds: new Set(['outgoing', 'shared']), draftFrameRate: 60, programFrameRate: 30, outgoingFrameRate: 120 };
  expect(browserFrameRateForSource('preview', scopes)).toBe(60);
  expect(browserFrameRateForSource('program', scopes)).toBe(30);
  expect(browserFrameRateForSource('outgoing', scopes)).toBe(120);
  expect(browserFrameRateForSource('shared', scopes)).toBe(120);
  expect(browserFrameRateForSource('shared', { ...scopes, outgoingSourceIds: new Set(), outgoingFrameRate: undefined })).toBe(60);
});

it('does not update inactive browser windows when the output rate changes', async () => {
  const setBrowserSourceActivity = vi.fn().mockResolvedValue(undefined);
  const api = { createBrowserSource: vi.fn().mockResolvedValue(undefined), closeBrowserSource: vi.fn().mockResolvedValue(undefined),
    setBrowserSourceActivity } as unknown as StreamAPI;
  const sources = ['visible', 'hidden'].map((id) => ({ id, kind: 'browser', url: 'https://example.com/' })) as RuntimeSource[];
  const { rerender } = renderHook(({ active, rate }) => useBrowserSessions({ api, sources, activeSourceIds: new Set(active),
    playbackSourceIds: new Set(), defaultViewport: { width: 1920, height: 1080 }, frameRateForSource: () => rate,
    onError: vi.fn() }), { initialProps: { active: ['visible', 'hidden'], rate: 60 } });
  await act(async () => {});
  rerender({ active: ['visible'], rate: 60 });
  await act(async () => {});
  expect(setBrowserSourceActivity).toHaveBeenCalledWith('hidden', expect.objectContaining({ active: false, frameRate: 1 }));
  setBrowserSourceActivity.mockClear();
  rerender({ active: ['visible'], rate: 120 });
  await act(async () => {});
  expect(setBrowserSourceActivity).toHaveBeenCalledExactlyOnceWith('visible', expect.objectContaining({ active: true, frameRate: 120 }));
});

it('serializes rapid track changes and keeps capture alive if adjustment fails', async () => {
  let resolveFirst!: () => void;
  const first = new Promise<void>((resolve) => { resolveFirst = resolve; });
  const applyConstraints = vi.fn().mockReturnValueOnce(first).mockRejectedValueOnce(new Error('unsupported'));
  const track = { readyState: 'live', applyConstraints } as unknown as MediaStreamTrack;
  const onError = vi.fn();
  const update = createDesktopFrameRateController();
  void update(track, 30, 'motion', () => true, onError);
  await Promise.resolve();
  void update(track, 60, 'motion', () => true, onError);
  const last = update(track, 120, 'motion', () => true, onError);
  expect(applyConstraints).toHaveBeenCalledTimes(1);
  resolveFirst();
  await last;
  expect(applyConstraints).toHaveBeenCalledTimes(2);
  expect(applyConstraints).toHaveBeenLastCalledWith({ frameRate: { ideal: 120, max: 120, min: 120 }, cursor: 'motion' });
  expect(onError).toHaveBeenCalledOnce();
  expect(track.readyState).toBe('live');
});

it('keeps the negotiated initial capture until the requested rate changes', async () => {
  const applyConstraints = vi.fn().mockResolvedValue(undefined);
  const track = { readyState: 'live', applyConstraints } as unknown as MediaStreamTrack;
  rememberDesktopFrameRate({ getVideoTracks: () => [track] } as unknown as MediaStream, 120, 'always');
  const update = createDesktopFrameRateController();
  await update(track, 120, 'always', () => true, vi.fn());
  expect(applyConstraints).not.toHaveBeenCalled();
  await update(track, 60, 'always', () => true, vi.fn());
  expect(applyConstraints).toHaveBeenCalledExactlyOnceWith({ frameRate: { ideal: 60, max: 60, min: 60 }, cursor: 'always' });
});

it('falls back to fractional and lower supported rates for an active track', async () => {
  const unsupported = Object.assign(new Error('Unsupported rate'), { name: 'OverconstrainedError', constraint: 'frameRate' });
  const applyConstraints = vi.fn().mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported).mockResolvedValueOnce(undefined);
  const track = { readyState: 'live', applyConstraints } as unknown as MediaStreamTrack;
  const onError = vi.fn();
  await createDesktopFrameRateController()(track, 120, 'never', () => true, onError);
  expect(applyConstraints.mock.calls.map(([constraints]) => constraints.frameRate.min)).toEqual([120, 119.88, 60]);
  expect(onError).not.toHaveBeenCalled();
});
