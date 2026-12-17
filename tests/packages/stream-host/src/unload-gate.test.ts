import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { attachUnloadGate } from '../../../../packages/stream-host/src/unload-gate';

function setup({ approved = false, closing = false, confirmed = true, flush = async () => undefined }: { approved?: boolean; closing?: boolean; confirmed?: boolean; flush?: () => Promise<void> } = {}) {
  const state = { approved, closing };
  const contents = Object.assign(new EventEmitter(), { reload: vi.fn(), isDestroyed: () => false });
  const onError = vi.fn();
  const host = { confirmReload: vi.fn(async () => confirmed), flush: vi.fn(flush), resume: vi.fn() };
  attachUnloadGate(contents as never, host, { isApproved: () => state.approved, isClosing: () => state.closing, onError });
  const unload = () => {
    const event = { preventDefault: vi.fn() };
    contents.emit('will-prevent-unload', event);
    return event.preventDefault.mock.calls.length > 0;
  };
  return { state, contents, onError, host, flush: host.flush, unload };
}

describe('attachUnloadGate', () => {
  it('lets an approved close or quit unload the page', () => {
    const { unload, flush } = setup({ approved: true });
    expect(unload()).toBe(true);
    expect(flush).not.toHaveBeenCalled();
  });

  it('saves the project before one reload, then blocks the next unload again', async () => {
    const { unload, contents, flush } = setup();
    expect(unload()).toBe(false);
    await vi.waitFor(() => expect(contents.reload).toHaveBeenCalledTimes(1));
    expect(flush).toHaveBeenCalledTimes(1);
    expect(unload()).toBe(true);
    expect(unload()).toBe(false);
  });

  it('asks before a reload ends what is live, and changes nothing when the operator cancels', async () => {
    const { unload, contents, host } = setup({ confirmed: false });
    expect(unload()).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(host.confirmReload).toHaveBeenCalledTimes(1);
    expect(host.flush).not.toHaveBeenCalled();
    expect(contents.reload).not.toHaveBeenCalled();
    unload();
    await new Promise((resolve) => setImmediate(resolve));
    expect(host.confirmReload).toHaveBeenCalledTimes(2);
  });

  it('keeps the page and reports when the project cannot be saved', async () => {
    const error = new Error('disk full');
    const { unload, contents, onError } = setup({ flush: () => Promise.reject(error) });
    expect(unload()).toBe(false);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(error));
    expect(contents.reload).not.toHaveBeenCalled();
  });

  it('leaves the page to a close that is being prepared', async () => {
    const { unload, flush } = setup({ closing: true });
    expect(unload()).toBe(false);
    expect(flush).not.toHaveBeenCalled();
  });

  it('drops the reload when a close starts while the project is being saved, and lets the page accept edits again', async () => {
    let finish = () => {};
    const { unload, state, contents, host } = setup({ flush: () => new Promise<void>((resolve) => { finish = resolve; }) });
    unload();
    await vi.waitFor(() => expect(host.flush).toHaveBeenCalled());
    state.closing = true;
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(contents.reload).not.toHaveBeenCalled();
    expect(host.resume).toHaveBeenCalledTimes(1);
  });
});
