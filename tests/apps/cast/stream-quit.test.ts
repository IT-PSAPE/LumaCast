import { describe, expect, it, vi } from 'vitest';
import { createStreamQuitPreparation, QuitGate } from '../../../apps/cast/main/stream/quit-gate';
import { summarizeStreamActivity } from '../../../apps/cast/renderer/application/stream/stream-summary';

describe('Cast Stream shutdown', () => {
  it('leaves outputs alone when quit is cancelled or saving fails', async () => {
    const host = { confirmQuit: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
      flush: vi.fn().mockRejectedValue(new Error('disk full')) };
    const report = vi.fn();
    const prepare = createStreamQuitPreparation(host, report);
    expect(await prepare()).toBe(false);
    expect(host.flush).not.toHaveBeenCalled();
    expect(await prepare()).toBe(false);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'disk full' }));
  });

  it('lets a quit take over a pending window close without duplicate confirmation', async () => {
    let confirm!: (value: boolean) => void;
    const prepare = vi.fn(() => new Promise<boolean>((resolve) => { confirm = resolve; }));
    const quit = vi.fn();
    const gate = new QuitGate({ hasStreamRuntime: () => true, prepare, quit,
      flush: async () => {}, prepareForTermination: () => {}, onForceError: vi.fn() });
    const close = gate.prepareWindowClose();
    const preventDefault = vi.fn();
    expect(gate.handleBeforeQuit({ preventDefault })).toBe(false);
    confirm(true);
    expect(await close).toBe(false);
    expect(prepare).toHaveBeenCalledOnce();
    expect(quit).toHaveBeenCalledOnce();
    expect(gate.approved).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it('finishes forced termination once even if a pending confirmation stalls and saving fails', async () => {
    let confirm!: (value: boolean) => void;
    const prepare = () => new Promise<boolean>((resolve) => { confirm = resolve; });
    const quit = vi.fn();
    const onForceError = vi.fn();
    const prepareForTermination = vi.fn();
    const flush = vi.fn().mockRejectedValue(new Error('disk full'));
    const gate = new QuitGate({
      hasStreamRuntime: () => true, prepare, quit, flush, prepareForTermination, onForceError,
    });
    const closing = gate.prepareWindowClose();
    gate.forceQuit();
    gate.forceQuit();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
    expect(onForceError).toHaveBeenCalledWith(expect.objectContaining({ message: 'disk full' }));
    expect(prepareForTermination).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
    confirm(true);
    expect(await closing).toBe(false);
    expect(quit).toHaveBeenCalledOnce();
  });

  it('keeps a failed stream visible beside a healthy recording', () => {
    expect(summarizeStreamActivity({ streamStatus: { state: 'error' }, streamUnhealthy: false,
      recording: { startedAt: 1, pausedAt: null, finalizing: false }, replayBufferStartedAt: null,
    })).toEqual({ text: 'Stream failed · Recording', tone: 'error' });
    expect(summarizeStreamActivity({ streamStatus: { state: 'stopped' }, streamUnhealthy: false,
      recording: { startedAt: null, pausedAt: null, finalizing: false }, replayBufferStartedAt: null,
    })).toBeNull();
  });
});
