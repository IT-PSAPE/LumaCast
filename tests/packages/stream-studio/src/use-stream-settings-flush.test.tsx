import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createDefaultStreamServiceSettings, type StreamAPI, type StreamServiceSettings } from '@lumacast/stream-model';
import { useStreaming } from '../../../../packages/stream-studio/src/features/streaming/use-streaming';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function renderStreaming(load: Promise<StreamServiceSettings>, save = vi.fn().mockResolvedValue(undefined)) {
  const api = {
    loadStreamServiceSettings: vi.fn(() => load),
    saveStreamServiceSettings: save,
    onStreamStatus: vi.fn(() => () => undefined),
  } as unknown as StreamAPI;
  const setActionError = vi.fn();
  const hook = renderHook(() => useStreaming({
    api, project: null, programCanvasRef: { current: null }, ensureMixer: vi.fn(), setActionError,
  }));
  return { ...hook, save, setActionError };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('stream settings flush', () => {
  it('does not save defaults during a late load and flushes a registered draft before the debounce', async () => {
    vi.useFakeTimers();
    const loading = deferred<StreamServiceSettings>();
    const { result, save } = renderStreaming(loading.promise);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(save).not.toHaveBeenCalled();
    const loaded = { ...createDefaultStreamServiceSettings(), customServer: 'rtmp://saved.example/live' };
    await act(async () => { loading.resolve(loaded); await loading.promise; });
    expect(result.current.streamServiceSettingsLoaded).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(save).not.toHaveBeenCalled();

    const unregister = result.current.registerSettingsCommit(() => {
      result.current.setStreamServiceSettings((current) => ({ ...current, customServer: 'rtmp://new.example/live' }));
    });
    await act(async () => { await result.current.flushSettings(); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ customServer: 'rtmp://new.example/live' }));
    unregister();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('serializes in-flight saves and persists the latest value after an older save', async () => {
    const first = deferred<void>();
    const save = vi.fn().mockImplementationOnce(() => first.promise).mockResolvedValue(undefined);
    const { result } = renderStreaming(Promise.resolve(createDefaultStreamServiceSettings()), save);
    await waitFor(() => expect(result.current.streamServiceSettingsLoaded).toBe(true));
    act(() => result.current.setStreamServiceSettings((current) => ({ ...current, customServer: 'rtmp://first.example/live' })));
    let firstFlush!: Promise<void>;
    act(() => { firstFlush = result.current.flushSettings(); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    act(() => result.current.setStreamServiceSettings((current) => ({ ...current, customServer: 'rtmp://second.example/live' })));
    let secondFlush!: Promise<void>;
    act(() => { secondFlush = result.current.flushSettings(); });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve(); await firstFlush; await secondFlush; });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toEqual(expect.objectContaining({ customServer: 'rtmp://second.example/live' }));
  });

  it('warns about locked credentials without blocking the restart needed to unlock them', async () => {
    const save = vi.fn().mockRejectedValue(Object.assign(new Error('Unlock the keychain.'), { name: 'StreamCredentialsLockedError' }));
    const { result, setActionError } = renderStreaming(Promise.resolve(createDefaultStreamServiceSettings()), save);
    await waitFor(() => expect(result.current.streamServiceSettingsLoaded).toBe(true));
    act(() => result.current.setStreamServiceSettings((current) => ({ ...current, customServer: 'rtmp://new.example/live' })));
    await act(async () => { await result.current.flushSettings(); });
    expect(setActionError).toHaveBeenCalledWith('Unlock the keychain.');
    expect(result.current.streamSettingsSaveError).toBe('Unlock the keychain.');
    expect(result.current.streamServiceSettings.customServer).toBe('rtmp://new.example/live');
  });

  it('rejects ordinary save failures for retry and keeps session-only keys nonfatal', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Disk full')).mockRejectedValueOnce(
      new Error("Error invoking remote method 'stream:save-stream-service-settings': StreamKeyNotPersistedError: Secure storage is unavailable."),
    );
    const { result } = renderStreaming(Promise.resolve(createDefaultStreamServiceSettings()), save);
    await waitFor(() => expect(result.current.streamServiceSettingsLoaded).toBe(true));
    act(() => result.current.setStreamServiceSettings((current) => ({ ...current, streamKey: 'session-key' })));
    await act(async () => { await expect(result.current.flushSettings()).rejects.toThrow('Disk full'); });
    expect(result.current.streamSettingsSaveError).toBe('Disk full');
    await act(async () => { await expect(result.current.flushSettings()).resolves.toBeUndefined(); });
    expect(result.current.streamSettingsSaveError).toBe('Secure storage is unavailable.');
    await act(async () => { await result.current.flushSettings(); });
    expect(save).toHaveBeenCalledTimes(2);
  });
});
