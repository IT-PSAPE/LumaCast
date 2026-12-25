import { AGENT_ACTION_IDS, type ActionId } from '@lumacast/commands';
import type { Id } from '@lumacast/kernel';
import {
  createDefaultAgentConfig,
  type AgentMessage,
  type AgentPermissionRules,
  type AgentThread,
  type AgentThreadEvent,
} from '@lumacast/agent-model';
import { toolNameForAction, type AgentActionResponse } from '@lumacast/protocol';
import { describe, expect, it, vi } from 'vitest';
import { CAST_ASSISTANT, createCastTools } from '../../../apps/cast/main/agent/cast-tools';
import { AgentRuntime } from '../../../packages/agent-host/src/agent-runtime';
import type { ProviderChatRequest, ProviderStreamEvent } from '../../../packages/agent-host/src/providers/types';

type CastBroker = Parameters<typeof createCastTools>[0];
type BrokerRequest = Parameters<CastBroker['request']>[0];
type BrokerOptions = NonNullable<Parameters<CastBroker['request']>[1]>;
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
  const setPermissions = vi.fn((ruleSet: 'chat' | 'apps', rules: AgentPermissionRules) => {
    Object.assign(config.permissions[ruleSet], rules);
    return config;
  });
  let complete: (() => void) | undefined;
  let reply: BrokerReply = async () => ({ requestId: 'request', outcome: 'succeeded', result: { title: secret } });
  const request = vi.fn((input: BrokerRequest, options: BrokerOptions = {}) => reply(input, options));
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
    configStore: { load: () => config, setPermissions },
    connections: { resolve: async () => ({ kind: 'key', apiKey: 'test-key' }), report: () => {}, takesPictures: async () => null },
    attachments: { get: () => [], discard: () => {} },
    openChatSession: async () => { throw new Error('Not used with a key'); },
    threadStore: {
      get: () => thread,
      appendMessage,
      updateMessage: (_id, id, patch) => {
        const message = thread.messages.find((item) => item.id === id)!;
        Object.assign(message, patch);
        return message;
      },
      removeMessagesAfter: () => {},
      savePicture: () => { throw new Error('No pictures here'); }, readPicture: () => null, removePicture: () => {},
    },
    app: CAST_ASSISTANT,
    tools: createCastTools({ request, beginBatch: () => 'batch', endBatch: () => {} }, { load: () => config }),
    createAdapter: () => ({ id: 'openai', listModels: async () => [], validateModel: async () => 'unknown', chat }),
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
  /** One turn that calls these actions, then a finished reply. */
  const callThenFinish = (...actionIds: ActionId[]) => {
    const calls = actionIds.map((actionId, index) => ({
      type: 'tool_call' as const, id: `call-${index}`, name: toolNameForAction(actionId), arguments: {}, rawArguments: '{}', parseError: null,
    }));
    let turn = 0;
    stream = async function* () {
      if (turn++ > 0) {
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
        return;
      }
      for (const call of calls) yield { ...call, type: 'tool_call_end' };
      yield { type: 'done', stopReason: 'tool_use', assistant: calls };
    };
  };
  return {
    callThenFinish,
    config, thread, events, setPermissions, request, chat, appendMessage, runtime, start, run,
    setReply: (next: BrokerReply) => { reply = next; },
    setStream: (next: () => AsyncIterable<ProviderStreamEvent>) => { stream = next; },
  };
}

describe('agent runtime permissions', () => {
  it('includes the overview when reading it runs without asking', async () => {
    const f = setup();
    await f.run();
    expect(f.request).toHaveBeenCalledWith(expect.objectContaining({
      actionId: 'project.getOverview', decision: 'auto', batchId: null,
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(f.chat.mock.calls[0]![0].system).toContain(secret);
    expect(f.chat.mock.calls[0]![0].system).toContain('Use short replies');
  });

  it.each(['ask', 'deny'] as const)('never requests or sends the overview when its rule is %s', async (rule) => {
    const f = setup();
    f.config.permissions.chat['project.getOverview'] = rule;
    await f.run();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.chat.mock.calls[0]![0].system).not.toContain(secret);
  });

  it('omits the overview when reading it fails', async () => {
    const f = setup();
    f.setReply(async () => ({ requestId: 'request', outcome: 'failed', error: 'Unavailable' }));
    await f.run();
    expect(f.chat.mock.calls[0]![0].system).not.toContain(secret);
  });

  it('refuses to start only when every action is blocked', async () => {
    const f = setup();
    f.config.permissions.chat = Object.fromEntries(AGENT_ACTION_IDS.map((id) => [id, 'deny'])) as AgentPermissionRules;
    await expect(f.start().sent).rejects.toThrow('turned off');
    delete f.config.permissions.chat['slide.take'];
    await f.run();
    expect(f.chat).toHaveBeenCalledOnce();
  });

  it('asks by the rule in force for each call, and saves Always Allow for that action only', async () => {
    const f = setup();
    f.callThenFinish('slide.take', 'slide.take', 'overlay.clearAll');
    f.setReply(async ({ actionId }) => ({ requestId: 'request', outcome: 'succeeded', result: null, ...(actionId === 'slide.take' ? { alwaysAllow: true } : {}) }));
    await f.run();
    expect(f.request.mock.calls.slice(1).map(([input]) => [input.actionId, input.decision])).toEqual([
      ['slide.take', 'ask'], ['slide.take', 'auto'], ['overlay.clearAll', 'ask'],
    ]);
    expect(f.setPermissions.mock.calls).toEqual([['chat', { 'slide.take': 'auto' }]]);
  });

  it('follows a rule changed in Settings while the reply is running', async () => {
    const f = setup();
    f.callThenFinish('slide.take', 'slide.take');
    f.setReply(async ({ actionId }) => {
      if (actionId === 'slide.take') f.config.permissions.chat['slide.take'] = 'deny';
      return { requestId: 'request', outcome: 'succeeded', result: null };
    });
    await f.run();
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.thread.messages.at(-1)?.parts).toMatchObject([{ status: 'succeeded' }, { status: 'denied' }]);
  });

  it('keeps the result of an action whose Always Allow could not be saved', async () => {
    const f = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    f.setPermissions.mockImplementation(() => { throw new Error('Disk full'); });
    f.callThenFinish('slide.take');
    f.setReply(async () => ({ requestId: 'request', outcome: 'succeeded', result: 'taken', alwaysAllow: true }));
    await f.run();
    expect(f.thread.messages.at(-1)?.parts[0]).toMatchObject({ status: 'succeeded', result: 'taken' });
  });

  it.each([
    ['a rule', 'Blocked in Settings › Assistant.'],
    ['the person', 'You didn’t allow this.'],
  ])('tells the model that %s blocked an action', async (by, shown) => {
    const f = setup();
    if (by === 'a rule') f.config.permissions.chat['slide.take'] = 'deny';
    f.setReply(async () => ({ requestId: 'request', outcome: 'denied', reason: 'user' }));
    f.callThenFinish('slide.take');
    await f.run();
    expect(f.thread.messages.at(-1)?.parts[0]).toMatchObject({ status: 'denied', error: shown });
    expect(f.chat.mock.calls[1]![0].messages.at(-1)).toMatchObject({
      role: 'tool_results', results: [{ isError: true, content: expect.stringContaining('The user has blocked this') }],
    });
  });

  it('stops without calling the provider when reading the overview is cancelled', async () => {
    const f = setup();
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
    f.config.permissions.chat['project.getOverview'] = 'deny';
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

  it('refuses withheld tools even if a provider calls one directly', async () => {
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
    expect(f.thread.messages.at(-1)?.parts[0]).toMatchObject({ status: 'failed', actionId: 'clipboard.read' });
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
