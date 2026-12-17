import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProject, type DesktopSourceOption } from '@lumacast/stream-model';
import { useDesktopCapturePicker } from '../../../../packages/stream-studio/src/features/capture/use-desktop-capture-picker';
import { useDesktopRestore } from '../../../../packages/stream-studio/src/features/capture/use-desktop-restore';
import type { CaptureCore } from '../../../../packages/stream-studio/src/features/capture/capture-core';
import type { UseCaptureParams } from '../../../../packages/stream-studio/src/features/capture/use-capture';
import type { RuntimeSource } from '../../../../packages/stream-studio/src/source/source-runtime';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const oldOption: DesktopSourceOption = {
  id: 'window:42:0', name: 'Editor', kind: 'window', thumbnail: '', appIconHash: 'a'.repeat(64),
};
const newOption: DesktopSourceOption = { ...oldOption, id: 'window:42:1', name: 'Edited' };

function setup() {
  const project = createDefaultProject();
  const source = {
    id: 'runtime', originSourceId: 'origin', name: 'Editor', kind: 'window', visible: true,
    muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 },
    captureId: oldOption.id, captureAudioEnabled: false,
  } as RuntimeSource;
  const api = {
    platform: 'darwin',
    listDesktopSources: vi.fn(async () => [oldOption]),
    resolveDesktopCapture: vi.fn(async () => newOption as DesktopSourceOption | null),
    prepareDesktopCapture: vi.fn(async () => undefined),
  };
  const core = {
    manualCaptureRevision: { current: 0 }, captureAudioApplicationRequest: { current: 0 },
    captureSessionGeneration: { current: 0 }, desktopRestoreAttempts: { current: new Map() },
    desktopRestoreQueue: { current: Promise.resolve() }, desktopRestoreRef: { current: () => undefined },
    runtimeRevision: 0, runtimes: { current: new Map() }, runtimeOwnershipEpochs: { current: new Map() },
    restoreBlockedProject: { current: null }, isVisibleInDraft: () => true, findSourceByOrigin: () => null,
    setSourceStatus: vi.fn(), clearSourceStatus: vi.fn(),
  } as unknown as CaptureCore;
  const params = {
    api, project, projectRef: { current: project }, allSources: [source], allSourcesRef: { current: [source] },
    activeSourceIds: new Set([source.id]), activeSourceIdsRef: { current: new Set([source.id]) },
    setActionError: vi.fn(), setWorking: vi.fn(), working: false, closeSourceMenu: vi.fn(),
    addToActiveScene: vi.fn(), updateSource: vi.fn(),
  } as unknown as UseCaptureParams;
  const attachRuntime = vi.fn(async () => undefined);
  const deps = { attachRuntime, startNativeAudioRuntime: vi.fn(async () => undefined) };
  return { core, params, api, source, deps, attachRuntime };
}

function fakeStream() {
  const track = { readyState: 'live', stop: vi.fn() };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] } as unknown as MediaStream };
}

describe('desktop capture picker', () => {
  it('refreshes an expired choice after starting the user-gesture media request', async () => {
    const { core, params, api, deps, attachRuntime } = setup();
    const { stream } = fakeStream();
    const getDisplayMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    let time = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => time);
    const { result } = renderHook(() => useDesktopCapturePicker(core, params, deps as never));
    await act(async () => { await result.current.openCapturePicker('window'); });
    time += 31_000;
    await act(async () => { await result.current.addDesktopCapture(oldOption); });
    expect(getDisplayMedia.mock.invocationCallOrder[0]).toBeLessThan(api.resolveDesktopCapture.mock.invocationCallOrder[0]!);
    expect(api.resolveDesktopCapture).toHaveBeenCalledWith('window', oldOption.id, {
      kind: 'window', name: 'Editor', appIconHash: oldOption.appIconHash,
    });
    expect(api.prepareDesktopCapture).toHaveBeenCalledWith(newOption.id, false);
    expect(attachRuntime).toHaveBeenCalledWith(expect.objectContaining({ captureId: newOption.id, name: 'Edited' }), stream);
  });

  it('stops the requested stream when an expired choice cannot be safely matched', async () => {
    const { core, params, api, deps, attachRuntime } = setup();
    api.resolveDesktopCapture.mockResolvedValue(null);
    const { stream, track } = fakeStream();
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn(async () => stream) } });
    let time = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => time);
    const { result } = renderHook(() => useDesktopCapturePicker(core, params, deps as never));
    await act(async () => { await result.current.openCapturePicker('window'); });
    time += 31_000;
    await act(async () => { await result.current.addDesktopCapture(oldOption); });
    expect(api.prepareDesktopCapture).not.toHaveBeenCalled();
    expect(attachRuntime).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(result.current.captureKind).toBe('window');
    expect(params.setActionError).toHaveBeenCalledWith(expect.stringContaining('no longer available'));
  });

  it('retries an interrupted restore after the picker closes', async () => {
    const { core, params, api, deps, attachRuntime } = setup();
    let finishFirst!: (value: DesktopSourceOption | null) => void;
    const first = new Promise<DesktopSourceOption | null>((resolve) => { finishFirst = resolve; });
    api.resolveDesktopCapture.mockReturnValueOnce(first);
    const { stream } = fakeStream();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
    const { result } = renderHook(() => {
      const picker = useDesktopCapturePicker(core, params, deps as never);
      useDesktopRestore(core, params, {
        ...deps, captureKind: picker.captureKind, restoreRevision: picker.restoreRevision,
        stopRuntimeRaw: vi.fn(), stripUnsupportedWindowAudio: vi.fn(),
      } as never);
      return picker;
    });
    await waitFor(() => expect(api.resolveDesktopCapture).toHaveBeenCalledTimes(1));
    await act(async () => { await result.current.openCapturePicker('window'); });
    act(() => result.current.resetPicker());
    await act(async () => { finishFirst(null); });
    await waitFor(() => expect(attachRuntime).toHaveBeenCalledWith(expect.objectContaining({ captureId: newOption.id }), stream));
    expect(api.resolveDesktopCapture).toHaveBeenCalledTimes(2);
    expect(params.setActionError).not.toHaveBeenCalledWith(expect.stringContaining('could not be restored'));
  });

  it('resumes an interrupted restore if listing fails', async () => {
    const { core, params, api, deps, attachRuntime } = setup();
    let finishFirst!: (value: DesktopSourceOption | null) => void;
    const first = new Promise<DesktopSourceOption | null>((resolve) => { finishFirst = resolve; });
    api.resolveDesktopCapture.mockReturnValueOnce(first);
    api.listDesktopSources.mockRejectedValueOnce(new Error('List failed'));
    const { stream } = fakeStream();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
    const { result } = renderHook(() => {
      const picker = useDesktopCapturePicker(core, params, deps as never);
      useDesktopRestore(core, params, {
        ...deps, captureKind: picker.captureKind, restoreRevision: picker.restoreRevision,
        stopRuntimeRaw: vi.fn(), stripUnsupportedWindowAudio: vi.fn(),
      } as never);
      return picker;
    });
    await waitFor(() => expect(api.resolveDesktopCapture).toHaveBeenCalledTimes(1));
    await act(async () => { await result.current.openCapturePicker('window'); });
    await act(async () => { finishFirst(null); });
    await waitFor(() => expect(attachRuntime).toHaveBeenCalledWith(expect.objectContaining({ captureId: newOption.id }), stream));
    expect(api.resolveDesktopCapture).toHaveBeenCalledTimes(2);
  });
});
