import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createDefaultProject, type StreamAPI } from '@lumacast/stream-model';
import { useRecording } from '../../../../packages/stream-studio/src/features/recording';
import { useReplayBuffer } from '../../../../packages/stream-studio/src/features/replay-buffer';
import type { AudioMixerEngine } from '../../../../packages/stream-studio/src/audio/audio-mixer';

afterEach(cleanup);

function params() {
  const canvas = { current: null as HTMLCanvasElement | null };
  return {
    canvas,
    setActionError: vi.fn(),
    value: {
      api: { loadRecordingPreferences: vi.fn().mockResolvedValue(null), listRecoveryFiles: vi.fn().mockResolvedValue([]) } as unknown as StreamAPI,
      project: createDefaultProject('darwin'),
      programCanvasRef: canvas,
      ensureMixer: () => ({ resume: () => Promise.reject(new Error('capture broke')) }) as unknown as AudioMixerEngine,
      working: false,
      setWorking: vi.fn(),
    },
  };
}

describe('recording and replay buffer failures', () => {
  it('records a start failure for the card, keeps the notification, and clears it on the next attempt', async () => {
    const { value, setActionError, canvas } = params();
    const { result } = renderHook(() => useRecording({ ...value, setActionError }));
    expect(result.current.recordingError).toBeNull();
    await act(async () => { await result.current.startRecording(); });
    expect(result.current.recordingError).toBe('Program output is not ready.');
    expect(setActionError).toHaveBeenCalledWith('Program output is not ready.');

    // The next attempt clears the failure before it fails again for a new reason.
    canvas.current = { captureStream: () => ({}) } as unknown as HTMLCanvasElement;
    await act(async () => { await result.current.startRecording(); });
    expect(result.current.recordingError).not.toBe('Program output is not ready.');
    expect(result.current.recordingError).toContain('Could not start recording');
  });

  it('records a replay buffer start failure and clears it on the next attempt', async () => {
    const { value, setActionError, canvas } = params();
    const { result } = renderHook(() => useReplayBuffer({ ...value, setActionError }));
    expect(result.current.replayBufferError).toBeNull();
    await act(async () => { await result.current.startReplayBuffer(); });
    expect(result.current.replayBufferError).toBe('Program output is not ready.');
    expect(setActionError).toHaveBeenCalledWith('Program output is not ready.');

    canvas.current = { captureStream: () => ({}) } as unknown as HTMLCanvasElement;
    await act(async () => { await result.current.startReplayBuffer(); });
    expect(result.current.replayBufferError).toContain('capture broke');
  });
});
