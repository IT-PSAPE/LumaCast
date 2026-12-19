import type { Id } from '@lumacast/kernel';
import {
  createDefaultAgentConfig, toolNameForAction,
  type AgentActionResponse, type AgentMessage, type AgentThread, type AgentThreadEvent,
} from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import { AgentRuntime, type AgentRuntimeDeps } from '../../../apps/cast/main/agent/agent-runtime';
import { SessionGrants } from '../../../apps/cast/main/agent/permission-policy';
import type { ProviderChatRequest, ProviderStreamEvent } from '../../../apps/cast/main/agent/providers/types';

type BrokerRequest = Parameters<AgentRuntimeDeps['broker']['request']>[0];
type BrokerOptions = Parameters<AgentRuntimeDeps['broker']['request']>[1];
type BrokerReply = (request: BrokerRequest, options: BrokerOptions) => Promise<AgentActionResponse>;

const threadId = 'thread' as Id;
const secret = 'Private project title';

function setup() {
  const config = createDefaultAgentConfig();
  config.provider = 'openai';
  config.model = 'test-model';
  config.instructions = 'Use short replies';
  const thread: AgentThread = {
    id: threadId, title: 'Test', createdAt: '', updatedAt: '', messageCount: 0,
    provider: null, model: null, messages: [],
  };
  const events: AgentThreadEvent[] = [];
  const grants = new SessionGrants();
  let complete: (() => void) | undefined;
  let reply: BrokerReply = async () => ({ requestId: 'request', outcome: 'succeeded', result: { title: secret } });
  const request = vi.fn((input: BrokerRequest, options: BrokerOptions) => reply(input, options));
  let stream: () => AsyncIterable<ProviderStreamEvent> = async function* () {
    yield { type: 'text_delta', text: 'Done' };
    yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
  };
  const chat = vi.fn((_input: ProviderChatRequest) => stream());
  const appendMessage = vi.fn((_id: Id, message: Omit<AgentMessage, 'id' | 'createdAt'>) => {
    const full = { ...message, id: `message-${thread.messages.length}` as Id, createdAt: '' };
    thread.messages.push(full);
    return full;
  });
  const runtime = new AgentRuntime({
    configStore: { load: () => config },
    credentialStore: { getKey: () => 'test-key' },
    threadStore: {
      get: () => thread,
      appendMessage,
      updateMessage: (_id, id, patch) => {
        const message = thread.messages.find((item) => item.id === id)!;
        Object.assign(message, patch);
        return message;
      },
    },
    broker: { request, beginBatch: () => 'batch', endBatch: () => {} },
    createAdapter: () => ({ id: 'openai', listModels: async () => [], validateModel: async () => 'unknown', chat }),
    grants,
    emit: (event) => {
      events.push(event);
      if (event.type === 'run_finished') complete?.();
    },
  });
  const start = () => {
    const finished = new Promise<void>((resolve) => { complete = resolve; });
    return { sent: runtime.sendMessage({ threadId, text: 'Hello' }), finished };
  };
  const run = async () => {
    const { sent, finished } = start();
    await sent;
    await finished;
    await vi.waitFor(() => expect(runtime.isRunning(threadId)).toBe(false));
  };
  return {
    config, thread, events, grants, request, chat, appendMessage, runtime, start, run,
    setReply: (next: BrokerReply) => { reply = next; },
    setStream: (next: () => AsyncIterable<ProviderStreamEvent>) => { stream = next; },
  };
}

describe('agent runtime permissions', () => {
  it('includes the overview only when reads are allowed and forwards the interlock setting', async () => {
    const f = setup();
    await f.run();
    expect(f.request).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'project.getOverview', decision: 'auto', interlockEnabled: true, batchId: null,
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(f.chat.mock.calls[0]![0].system).toContain(secret);
    expect(f.chat.mock.calls[0]![0].system).toContain('Use short replies');
  });

  it('never requests or sends the overview when reads are denied, even with a session grant', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'deny';
    f.grants.grant('in-app', 'read');
    await f.run();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.chat.mock.calls[0]![0].system).not.toContain(secret);
  });

  it('omits the overview when the user denies the prompt or the read fails', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'ask';
    f.config.inApp.showSafetyInterlock = false;
    f.setReply(async () => ({ requestId: 'request', outcome: 'denied', reason: 'user' }));
    await f.run();
    expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ decision: 'ask', interlockEnabled: false }), expect.anything());
    expect(f.chat.mock.calls[0]![0].system).not.toContain(secret);
    f.setReply(async () => ({ requestId: 'request', outcome: 'failed', error: 'Unavailable' }));
    await f.run();
    expect(f.chat.mock.calls[1]![0].system).not.toContain(secret);
  });

  it('honours an always-allow answer for the same risk on later reads', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'ask';
    f.setReply(async () => ({ requestId: 'request', outcome: 'succeeded', result: secret, alwaysAllow: 'read' }));
    await f.run();
    expect(f.request.mock.calls[0]![0].decision).toBe('ask');
    expect(f.chat.mock.calls[0]![0].system).toContain(secret);
    await f.run();
    expect(f.request.mock.calls[1]![0].decision).toBe('auto');
  });

  it('does not grant an unrelated risk class from an overview response', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'ask';
    f.setReply(async () => ({ requestId: 'request', outcome: 'succeeded', result: secret, alwaysAllow: 'broadcast' }));
    await f.run();
    expect(f.grants.has('in-app', 'broadcast')).toBe(false);
    expect(f.grants.has('in-app', 'read')).toBe(false);
  });

  it('stops without calling the provider when an overview prompt is cancelled', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'ask';
    f.setReply((_request, options) => new Promise((resolve) => {
      options?.signal?.addEventListener('abort', () => resolve({ requestId: 'request', outcome: 'cancelled' }), { once: true });
    }));
    const { sent, finished } = f.start();
    await sent;
    f.runtime.stopAll();
    await finished;
    expect(f.chat).not.toHaveBeenCalled();
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'stopped' });
  });

  it('stops a pending tool call and does not execute later calls in its batch', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'ask';
    const name = toolNameForAction('project.getOverview');
    const calls = ['first', 'second'].map((id) => ({
      type: 'tool_call' as const, id, name, arguments: {}, rawArguments: '{}', parseError: null,
    }));
    f.setStream(async function* () {
      for (const call of calls) yield { ...call, type: 'tool_call_end' };
      yield { type: 'done', stopReason: 'tool_use', assistant: calls };
    });
    let pending!: () => void;
    const waiting = new Promise<void>((resolve) => { pending = resolve; });
    f.setReply(async (_request, options) => {
      if (f.request.mock.calls.length === 1) return { requestId: 'request', outcome: 'succeeded', result: secret };
      pending();
      return new Promise((resolve) => {
        options?.signal?.addEventListener('abort', () => resolve({ requestId: 'request', outcome: 'cancelled' }), { once: true });
      });
    });
    const { sent, finished } = f.start();
    await sent;
    await waiting;
    f.runtime.stopAll();
    await finished;
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.chat).toHaveBeenCalledTimes(1);
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'stopped' });
    expect(f.thread.messages.at(-1)?.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ callId: 'first', status: 'cancelled' }),
      expect.objectContaining({ callId: 'second', status: 'cancelled' }),
    ]));
  });

  it('denies a provider-requested read without contacting the broker', async () => {
    const f = setup();
    f.config.inApp.matrix.read = 'deny';
    const call = { type: 'tool_call' as const, id: 'call', name: toolNameForAction('project.getOverview'),
      arguments: {}, rawArguments: '{}', parseError: null };
    let turn = 0;
    f.setStream(async function* () {
      if (turn++ === 0) {
        yield { ...call, type: 'tool_call_end' };
        yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
      } else {
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
      }
    });
    await f.run();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.thread.messages.at(-1)?.parts[0]).toMatchObject({ status: 'denied', result: null });
  });

  it('treats a provider abort as a stopped run', async () => {
    const f = setup();
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    f.chat.mockImplementation(async function* ({ signal }) {
      started();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
      });
      yield { type: 'done', stopReason: 'end_turn', assistant: [] };
    });
    const { sent, finished } = f.start();
    await sent;
    await waiting;
    f.runtime.stopAll();
    await finished;
    expect(f.events.some((event) => event.type === 'run_error')).toBe(false);
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'stopped' });
  });

  it('refuses excluded tools even if a provider calls one directly', async () => {
    const f = setup();
    const call = { type: 'tool_call' as const, id: 'call', name: toolNameForAction('clipboard.read'),
      arguments: {}, rawArguments: '{}', parseError: null };
    let turn = 0;
    f.setStream(async function* () {
      if (turn++ === 0) {
        yield { ...call, type: 'tool_call_end' };
        yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
      } else {
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
      }
    });
    await f.run();
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.thread.messages.at(-1)?.parts[0]).toMatchObject({ status: 'denied', actionId: 'clipboard.read' });
  });

  it('rejects the send if the initial user message cannot be saved', async () => {
    const f = setup();
    f.appendMessage.mockImplementation(() => { throw new Error('Disk unavailable'); });
    const { sent } = f.start();
    await expect(sent).rejects.toThrow('Disk unavailable');
    expect(f.events).toEqual([]);
    expect(f.thread.messages).toEqual([]);
    expect(f.runtime.isRunning(threadId)).toBe(false);
    expect(f.chat).not.toHaveBeenCalled();
  });

  it('reports a placeholder write failure after saving the user message', async () => {
    const f = setup();
    const append = f.appendMessage.getMockImplementation()!;
    let count = 0;
    f.appendMessage.mockImplementation((...args) => {
      if (++count === 2) throw new Error('Disk unavailable');
      return append(...args);
    });
    await f.run();
    expect(f.events).toEqual([
      { type: 'run_error', threadId, code: 'internal', message: 'Disk unavailable' },
      expect.objectContaining({ type: 'run_finished', threadId, reason: 'error' }),
    ]);
    expect(f.thread.messages).toMatchObject([{ role: 'user', parts: [{ type: 'text', text: 'Hello' }] }]);
    expect(f.runtime.isRunning(threadId)).toBe(false);
    expect(f.chat).not.toHaveBeenCalled();
  });
});
