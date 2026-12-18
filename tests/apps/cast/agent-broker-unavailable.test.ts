import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { AGENT_ACTION_EVENTS } from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import { AgentActionBroker } from '../../../apps/cast/main/agent/action-broker';

const principal = { kind: 'in-app', threadId: 'thread' } as const;
const input = { principal, actionId: 'slide.take', params: {}, decision: 'auto', interlockEnabled: true, batchId: null } as const;

describe('agent broker unavailable windows', () => {
  it('settles pre-aborted and unavailable requests without opening a prompt', async () => {
    const controller = new AbortController();
    controller.abort();
    const getWindow = vi.fn((): BrowserWindow | null => null);
    const broker = new AgentActionBroker(getWindow);
    await expect(broker.request(input, { signal: controller.signal })).resolves.toMatchObject({ outcome: 'cancelled' });
    expect(getWindow).not.toHaveBeenCalled();
    await expect(broker.request(input)).resolves.toMatchObject({ outcome: 'failed', error: expect.stringContaining('No application window') });
    getWindow.mockReturnValue({ isDestroyed: () => true } as BrowserWindow);
    await expect(broker.request(input)).resolves.toMatchObject({ outcome: 'failed' });
    expect(broker.pendingCount).toBe(0);
    const batch = broker.beginBatch(principal);
    broker.endBatch(batch, principal);
    expect(broker.pendingCount).toBe(0);
  });

  it('keeps the first response if delivery fails after the renderer answered', async () => {
    const contents = Object.assign(new EventEmitter(), {
      send: vi.fn((_channel: string, payload: { requestId: string }) => {
        broker.handleResponse({ requestId: payload.requestId, outcome: 'succeeded', result: 'taken' });
        throw new Error('Window closed after answering');
      }),
    });
    const broker = new AgentActionBroker(() => ({ isDestroyed: () => false, webContents: contents }) as unknown as BrowserWindow);
    await expect(broker.request(input)).resolves.toMatchObject({ outcome: 'succeeded', result: 'taken' });
    expect(broker.pendingCount).toBe(0);
  });

  it('sends matching batch events while the window is alive', () => {
    const contents = Object.assign(new EventEmitter(), { send: vi.fn() });
    const broker = new AgentActionBroker(() => ({ isDestroyed: () => false, webContents: contents }) as unknown as BrowserWindow);
    const batch = broker.beginBatch(principal);
    broker.endBatch(batch, principal);
    expect(contents.send.mock.calls).toEqual([
      [AGENT_ACTION_EVENTS.batch, { batchId: batch, phase: 'begin', principal }],
      [AGENT_ACTION_EVENTS.batch, { batchId: batch, phase: 'end', principal }],
    ]);
  });
});
