// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CaptureCore } from '../../../packages/stream-studio/src/features/capture/capture-core';
import { useInputRestore } from '../../../packages/stream-studio/src/features/capture/use-input-restore';
import type { UseCaptureParams } from '../../../packages/stream-studio/src/features/capture/use-capture';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('asks for a camera again only when the operator does, after another app had it', async () => {
  const stream = { getTracks: () => [], getVideoTracks: () => [{ readyState: 'live' }], getAudioTracks: () => [] };
  const getUserMedia = vi.fn().mockRejectedValueOnce(new DOMException('Could not start video source', 'NotReadableError')).mockResolvedValue(stream);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices: async () => [] } });
  const setActionError = vi.fn();
  const setSourceStatus = vi.fn();
  const runtimes = new Map<string, unknown>();
  const attachRuntime = vi.fn(async (source: { id: string }, attached: unknown) => { runtimes.set(source.id, attached); });
  const source = { id: 'cam', kind: 'camera', name: 'Front', deviceId: 'device' };
  const sources = [source];
  const active = new Set(['cam']);
  const { result } = renderHook(() => {
    const [runtimeRevision, setRuntimeRevision] = useState(0);
    const refs = useRef({
      inputRestoreAttempts: { current: new Set<string>() }, inputRestoreInFlight: { current: new Set<string>() },
      runtimes: { current: runtimes }, runtimeOwnershipEpochs: { current: new Map() },
      restoreBlockedProject: { current: null }, captureSessionGeneration: { current: 0 },
      setInputDeviceOptions: vi.fn(), setSourceStatus, clearSourceStatus: vi.fn(), reportCameraAudioFailure: vi.fn(),
    }).current;
    const core = { ...refs, inputDeviceRevision: 0, runtimeRevision, setRuntimeRevision } as unknown as CaptureCore;
    const params = {
      projectRef: { current: {} }, allSources: sources, allSourcesRef: { current: sources },
      activeSourceIds: active, activeSourceIdsRef: { current: active }, setActionError,
    } as unknown as UseCaptureParams;
    return { ...useInputRestore(core, params, { attachRuntime, stopRuntimeRaw: vi.fn() } as never), setRuntimeRevision };
  });
  await waitFor(() => expect(setActionError).toHaveBeenCalledWith('Front is unavailable.'));
  await act(async () => { result.current.setRuntimeRevision((value) => value + 1); });
  expect(getUserMedia).toHaveBeenCalledOnce();

  await act(async () => { result.current.retryInput({ id: 'other' }); });
  expect(getUserMedia).toHaveBeenCalledOnce();
  await act(async () => { result.current.retryInput({ id: 'cam' }); });
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(attachRuntime).toHaveBeenCalledExactlyOnceWith(source, stream));
  await act(async () => { result.current.retryInput({ id: 'cam' }); });
  expect(getUserMedia).toHaveBeenCalledTimes(2);
});
