import { EventEmitter } from 'node:events';
import { AGENT_ACTION_EVENTS } from '@lumacast/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_WINDOW_GONE_REASON, AgentActionBroker } from '../../../apps/cast/main/agent/action-broker';
import { cancelledResponse } from '../../../apps/cast/renderer/application/agent/permission-gate';
import {
  cancelAgentPermissionPrompt, denyAllAgentPermissionPrompts, getQueue, popAgentPermission, requestAgentPermission,
} from '../../../apps/cast/renderer/features/agent/permission-queue';

class FakeContents extends EventEmitter {
  sent: Array<{ channel: string; payload: unknown }> = [];
  send(channel: string, payload: unknown) { this.sent.push({ channel, payload }); }
  cancelledIds() {
    return this.sent.filter((m) => m.channel === AGENT_ACTION_EVENTS.cancelled).map((m) => (m.payload as { requestId: string }).requestId);
  }
}

function setup() {
  const contents = new FakeContents();
  const window = { webContents: contents, isDestroyed: () => false };
  const broker = new AgentActionBroker(() => window as never);
  return { contents, broker };
}

const askInput = {
  principal: { kind: 'in-app' },
  actionId: 'playlist.delete',
  params: {},
  decision: 'ask',
  interlockEnabled: false,
} as never;

describe('agent action broker settles pending requests', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('abandonAll fails pending ask requests and tells the renderer to close the prompts', async () => {
    const { broker, contents } = setup();
    const a = broker.request(askInput);
    const b = broker.request(askInput);
    expect(broker.pendingCount).toBe(2);
    broker.abandonAll('gone');
    const results = await Promise.all([a, b]);
    expect(results.every((r) => r.outcome === 'failed')).toBe(true);
    expect(broker.pendingCount).toBe(0);
    expect(contents.cancelledIds()).toHaveLength(2);
  });

  it('abandons pending requests once a reload commits, and on crash and destroy', async () => {
    const { broker, contents } = setup();
    const first = broker.request(askInput);
    // A reload refused by beforeunload starts but never commits.
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    contents.emit('did-navigate-in-page');
    expect(broker.pendingCount).toBe(1);

    contents.emit('did-navigate');
    await expect(first).resolves.toMatchObject({ outcome: 'failed', error: AGENT_WINDOW_GONE_REASON });

    const crashed = broker.request(askInput);
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    await expect(crashed).resolves.toMatchObject({ outcome: 'failed' });

    const destroyed = broker.request(askInput);
    contents.emit('destroyed');
    await expect(destroyed).resolves.toMatchObject({ outcome: 'failed' });
  });

  it('settles when a renderer disappears during delivery or cancellation', async () => {
    const { broker, contents } = setup();
    const controller = new AbortController();
    const pending = broker.request(askInput, { signal: controller.signal });
    vi.spyOn(contents, 'send').mockImplementation(() => { throw new Error('Destroyed'); });
    controller.abort();
    await expect(pending).resolves.toMatchObject({ outcome: 'cancelled' });
    await expect(broker.request(askInput)).resolves.toMatchObject({ outcome: 'failed' });
    expect(broker.pendingCount).toBe(0);
  });

  it('ignores destruction of an old window for requests sent to a new window', async () => {
    const old = new FakeContents();
    let contents = old;
    const broker = new AgentActionBroker(() => ({ webContents: contents, isDestroyed: () => false }) as never);
    const previous = broker.request(askInput);
    contents = new FakeContents();
    const next = broker.request(askInput);
    old.emit('destroyed');
    await expect(previous).resolves.toMatchObject({ outcome: 'failed' });
    expect(broker.pendingCount).toBe(1);
    expect(contents.cancelledIds()).toHaveLength(0);
    broker.abandonAll('shutdown');
    await expect(next).resolves.toMatchObject({ outcome: 'failed' });
  });

  it('attaches listeners once per web contents', () => {
    const { broker, contents } = setup();
    void broker.request(askInput);
    void broker.request(askInput);
    expect(contents.listenerCount('did-navigate')).toBe(1);
    expect(contents.listenerCount('render-process-gone')).toBe(1);
    broker.abandonAll('x');
  });

  it('notifies the renderer when a request times out', async () => {
    vi.useFakeTimers();
    const { broker, contents } = setup();
    const pending = broker.request(askInput, { timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(60);
    await expect(pending).resolves.toMatchObject({ outcome: 'failed' });
    expect(contents.cancelledIds()).toHaveLength(1);
  });

  it('does not notify the renderer for its own answer', async () => {
    const { broker, contents } = setup();
    const pending = broker.request(askInput);
    const requestId = (contents.sent[0]!.payload as { requestId: string }).requestId;
    broker.handleResponse({ requestId, outcome: 'denied', reason: 'user' });
    await expect(pending).resolves.toMatchObject({ outcome: 'denied' });
    expect(contents.cancelledIds()).toHaveLength(0);
  });
});

describe('renderer prompt queue and cancellation gate', () => {
  const prompt = (requestId: string) => ({
    principal: { kind: 'in-app' }, actionId: 'playlist.delete', title: 'Delete', risk: 'destructive', params: {}, interlock: false, requestId,
  }) as never;

  afterEach(() => { denyAllAgentPermissionPrompts(); });

  it('closes a cancelled prompt as a denial and keeps the others', async () => {
    const first = requestAgentPermission(prompt('r1'));
    const second = requestAgentPermission(prompt('r2'));
    cancelAgentPermissionPrompt('r1');
    await expect(first).resolves.toBe('deny');
    expect(getQueue().map((e) => e.prompt.requestId)).toEqual(['r2']);
    popAgentPermission('allow-once');
    await expect(second).resolves.toBe('allow-once');
  });

  it('never runs an action whose request was cancelled before Allow arrived', async () => {
    const cancelled = new Set<string>();
    const execute = vi.fn();
    // Mirrors the dispatcher: ask, re-check after the prompt, then execute.
    async function run(requestId: string) {
      const answer = await requestAgentPermission(prompt(requestId));
      const stale = cancelledResponse(requestId, (id) => cancelled.has(id));
      if (stale) return stale;
      if (answer === 'deny') return { requestId, outcome: 'denied' };
      execute();
      return { requestId, outcome: 'succeeded' };
    }
    const running = run('r1');
    cancelled.add('r1');
    popAgentPermission('allow-once'); // Allow lands after cancellation, before the prompt is closed.
    await expect(running).resolves.toEqual({ requestId: 'r1', outcome: 'cancelled' });
    expect(execute).not.toHaveBeenCalled();
  });
});
