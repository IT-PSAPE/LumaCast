import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChangeBroadcaster } from '../../../../apps/flux/main/change-broadcast';
import { throttle } from '../../../../apps/flux/main/throttle';

describe('change broadcaster', () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    vi.useFakeTimers();
    const send = vi.fn();
    const prune = vi.fn();
    return { send, prune, broadcaster: createChangeBroadcaster({ send, prune, delayMs: 75 }) };
  }

  it('coalesces a burst of export progress into one notification', () => {
    const { send, broadcaster } = setup();
    for (let i = 0; i < 1000; i++) broadcaster.onChange({ kind: 'jobs' });
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(75);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends a catalog mutation exactly once, absorbing pending progress', () => {
    const { send, prune, broadcaster } = setup();
    broadcaster.onChange({ kind: 'jobs' });
    broadcaster.onChange(undefined);
    expect(send).toHaveBeenCalledTimes(1);
    expect(prune).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(200);
    expect(send).toHaveBeenCalledTimes(1);
    broadcaster.onChange(undefined);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not echo UI selection changes but forwards agent ones and missing flags', () => {
    const { send, prune, broadcaster } = setup();
    broadcaster.onChange({ kind: 'selection', source: 'UI' });
    expect(send).not.toHaveBeenCalled();
    broadcaster.onChange({ kind: 'selection', source: 'MCP' });
    broadcaster.onChange({ kind: 'missing' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(prune).not.toHaveBeenCalled();
  });

  it('stops notifying after dispose', () => {
    const { send, broadcaster } = setup();
    broadcaster.onChange({ kind: 'jobs' });
    broadcaster.dispose();
    vi.advanceTimersByTime(200);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('throttle', () => {
  it('runs at most once per interval', () => {
    let now = 1000;
    const fn = vi.fn();
    const run = throttle(fn, 5000, () => now);
    run();
    now += 4999;
    run();
    now += 1;
    run();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
