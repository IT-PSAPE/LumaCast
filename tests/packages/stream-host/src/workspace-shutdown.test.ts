// @vitest-environment node
import { EventEmitter } from 'node:events';
import type { IpcMain, IpcMainEvent, WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceShutdown } from '../../../../packages/stream-host/src/workspace-shutdown';
import { IPC_CHANNELS } from '@lumacast/stream-model';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
function fixture({ mounted = true } = {}) {
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, isCrashed: (): boolean => false, mainFrame: { url: 'app://trusted' }, send: vi.fn() });
  const drain = vi.fn().mockResolvedValue(undefined);
  const recordingExport = { isExporting: vi.fn(() => false), offerCancellation: vi.fn<(signal: AbortSignal) => void>() };
  const shutdown = new WorkspaceShutdown(ipc as unknown as IpcMain, () => contents as unknown as WebContents, (url) => url === 'app://trusted', drain, 100, recordingExport);
  const ack = (saved = true, id = contents.send.mock.calls[0]?.[1], sender = contents, frame = contents.mainFrame) => {
    ipc.emit(IPC_CHANNELS.projectFlushed, { sender, senderFrame: frame } as unknown as IpcMainEvent, id, saved);
  };
  const listen = (listening: boolean, sender = contents) => {
    ipc.emit(IPC_CHANNELS.projectFlushListening, { sender, senderFrame: sender.mainFrame } as unknown as IpcMainEvent, listening);
  };
  if (mounted) listen(true);
  return { ipc, contents, drain, shutdown, ack, listen, recordingExport };
}
afterEach(() => vi.useRealTimers());

describe('Stream graceful workspace shutdown', () => {
  it('coalesces repeated close/quit requests and waits for renderer ACK plus accepted store writes', async () => {
    const f = fixture();
    const writes = deferred();
    f.drain.mockImplementationOnce(() => writes.promise);
    const first = f.shutdown.flush();
    expect(f.shutdown.flush()).toBe(first);
    expect(f.contents.send).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.flushProject, 1);
    expect(f.drain).not.toHaveBeenCalled();
    f.ack();
    await Promise.resolve();
    expect(f.drain).toHaveBeenCalledTimes(1);
    let done = false;
    void first.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    writes.resolve();
    await first;
    expect(f.ipc.listenerCount(IPC_CHANNELS.projectFlushed)).toBe(0);
    expect(f.contents.listenerCount('destroyed')).toBe(0);
    expect(f.contents.listenerCount('render-process-gone')).toBe(0);
  });

  it('keeps a close frozen when it takes over a reload and rejects new recording opens after the drain', async () => {
    const f = fixture();
    const reload = f.shutdown.flush('reload');
    expect(f.shutdown.acceptsRecordingOpens).toBe(true);
    expect(f.shutdown.flush()).toBe(reload);
    f.ack();
    await reload;
    f.shutdown.resume('reload');
    expect(f.shutdown.isClosing).toBe(true);
    expect(f.shutdown.acceptsRecordingOpens).toBe(false);
    expect(f.contents.send).toHaveBeenCalledTimes(1);
    f.shutdown.pageLost();
    expect(f.shutdown.acceptsRecordingOpens).toBe(true);
  });

  it('keeps starts blocked after a forced export interruption', async () => {
    const f = fixture();
    const pending = f.shutdown.flush();
    f.shutdown.prepareForTermination();
    f.ack(false);
    await expect(pending).rejects.toThrow();
    expect(f.shutdown.isClosing).toBe(true);
    expect(f.shutdown.acceptsRecordingOpens).toBe(false);
    expect(f.contents.send).toHaveBeenCalledTimes(1);
  });

  it('allows progressing exports to finish, dismisses the cancel prompt and surfaces recovery details', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.recordingExport.isExporting.mockReturnValue(true);
    const flush = f.shutdown.flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(f.recordingExport.offerCancellation).toHaveBeenCalledOnce();
    const signal = f.recordingExport.offerCancellation.mock.calls[0]![0];
    expect(signal.aborted).toBe(false);
    const detail = 'Recording export cancelled. Recovery WebM files: video.webm.';
    f.ipc.emit(IPC_CHANNELS.projectFlushed, { sender: f.contents, senderFrame: f.contents.mainFrame }, 1, false, detail);
    await expect(flush).rejects.toThrow(detail);
    expect(signal.aborted).toBe(true);
    expect(f.contents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.flushProject, 1, false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a failed final save, resumes edits, and allows the next close attempt', async () => {
    const f = fixture();
    const first = f.shutdown.flush();
    f.ack(false);
    await expect(first).rejects.toThrow('could not be saved');
    expect(f.drain).not.toHaveBeenCalled();
    expect(f.contents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.flushProject, 1, false);
    const retry = f.shutdown.flush();
    f.ack(true, 2);
    await retry;
    expect(f.drain).toHaveBeenCalledTimes(1);
  });

  it('ignores stale request IDs and ACKs from another window, subframe, or URL', async () => {
    const f = fixture();
    const closing = f.shutdown.flush();
    f.ack(true, 0);
    f.ack(true, 1, {} as typeof f.contents);
    f.ack(true, 1, f.contents, { url: 'app://untrusted' });
    expect(f.drain).not.toHaveBeenCalled();
    f.contents.mainFrame.url = 'app://untrusted';
    f.ack();
    expect(f.drain).not.toHaveBeenCalled();
    f.contents.mainFrame.url = 'app://trusted';
    f.ack();
    await closing;
  });

  it('has nothing to wait for while no studio is mounted, and waits again once one is', async () => {
    const f = fixture({ mounted: false });
    await f.shutdown.flush();
    expect(f.contents.send).not.toHaveBeenCalled();
    expect(f.drain).toHaveBeenCalledTimes(1);
    f.listen(true, {} as typeof f.contents);
    await f.shutdown.flush();
    expect(f.contents.send).not.toHaveBeenCalled();
    f.listen(true);
    const closing = f.shutdown.flush();
    expect(f.contents.send).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.flushProject, 1);
    f.ack();
    await closing;
    f.listen(false);
    await f.shutdown.flush();
    expect(f.contents.send).toHaveBeenCalledTimes(1);
  });

  it('forgets a page that reloaded or crashed, and stops tracking when disposed', async () => {
    const f = fixture();
    f.shutdown.pageLost();
    await f.shutdown.flush();
    expect(f.contents.send).not.toHaveBeenCalled();
    f.shutdown.dispose();
    expect(f.ipc.listenerCount(IPC_CHANNELS.projectFlushListening)).toBe(0);
  });

  it('times out an unresponsive renderer without treating its revision as saved', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const closing = f.shutdown.flush();
    const rejected = expect(closing).rejects.toThrow('did not respond');
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(f.drain).not.toHaveBeenCalled();
    expect(f.contents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.flushProject, 1, false);
    expect(f.ipc.listenerCount(IPC_CHANNELS.projectFlushed)).toBe(0);
  });

  it('drains accepted writes when the renderer is already gone or crashes during flush', async () => {
    const absentDrain = vi.fn().mockResolvedValue(undefined);
    const absent = new WorkspaceShutdown(new EventEmitter() as unknown as IpcMain, () => null, () => true, absentDrain);
    await absent.flush();
    expect(absentDrain).toHaveBeenCalledTimes(1);
    const f = fixture();
    const closing = f.shutdown.flush();
    f.contents.emit('render-process-gone');
    await closing;
    expect(f.drain).toHaveBeenCalledTimes(1);
    const crashed = fixture();
    crashed.contents.isCrashed = () => true;
    await crashed.shutdown.flush();
    expect(crashed.contents.send).not.toHaveBeenCalled();
    expect(crashed.drain).toHaveBeenCalledTimes(1);
  });

  it('resumes renderer editing when the accepted store drain fails', async () => {
    const f = fixture();
    f.drain.mockRejectedValueOnce(new Error('Store drain failed'));
    const closing = f.shutdown.flush();
    f.ack();
    await expect(closing).rejects.toThrow('Store drain failed');
    expect(f.contents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.flushProject, 1, false);
    const retry = f.shutdown.flush();
    expect(f.contents.send).toHaveBeenLastCalledWith(IPC_CHANNELS.flushProject, 2);
    f.ack(true, 2);
    await retry;
  });
});
