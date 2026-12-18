import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDefaultAgentConfig, matrixForTier, toolNameForAction, type AgentThreadEvent, type AgentActionResponse } from '@lumacast/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentRuntime, historyToProviderMessages, MAX_ITERATIONS, serialiseToolResult, type AgentRuntimeDeps,
} from '../../../apps/cast/main/agent/agent-runtime';
import { AgentThreadStore } from '../../../apps/cast/main/agent/thread-store';
import type { ProviderChatRequest, ProviderStreamEvent } from '../../../apps/cast/main/agent/providers/types';

let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-agent-conversation-'));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });

function setup() {
  const config = createDefaultAgentConfig();
  config.provider = 'openai';
  config.model = 'test-model';
  const threads = new AgentThreadStore(directory);
  const thread = threads.create({ provider: null, model: null });
  const events: AgentThreadEvent[] = [];
  const request = vi.fn(async (): Promise<AgentActionResponse> => ({ requestId: 'request', outcome: 'succeeded', result: { title: 'Project' } }));
  const beginBatch = vi.fn(() => 'batch');
  const endBatch = vi.fn();
  let stream: (input: ProviderChatRequest) => AsyncIterable<ProviderStreamEvent> = async function* () {
    yield { type: 'text_delta', text: 'Hello' };
    yield { type: 'usage', inputTokens: 4, outputTokens: 1 };
    yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Hello' }] };
  };
  const chat = vi.fn((input: ProviderChatRequest) => stream(input));
  const getKey = vi.fn((): string | null => 'fake-credential');
  const deps: AgentRuntimeDeps = {
    configStore: { load: () => config }, credentialStore: { getKey }, threadStore: threads,
    broker: { request, beginBatch, endBatch },
    createAdapter: () => ({ id: 'openai', listModels: async () => [], validateModel: async () => 'unknown', chat }),
    emit: (event) => { events.push(event); },
  };
  const runtime = new AgentRuntime(deps);
  async function run(text = 'Hello there') {
    await runtime.sendMessage({ threadId: thread.id, text });
    await vi.waitFor(() => expect(runtime.isRunning(thread.id)).toBe(false));
    return threads.get(thread.id)!;
  }
  return { config, threads, thread, events, request, beginBatch, endBatch, chat, getKey, deps, runtime, run,
    setStream: (next: typeof stream) => { stream = next; } };
}

function tool(name: string, id = 'call', args: unknown = {}) {
  return { type: 'tool_call' as const, id, name, arguments: args, rawArguments: JSON.stringify(args), parseError: null };
}

describe('agent conversation lifecycle', () => {
  it('persists streamed replies, usage and prior messages for later turns', async () => {
    const f = setup();
    const first = await f.run();
    expect(first).toMatchObject({ title: 'Hello there', messageCount: 2 });
    expect(first.messages[1]).toMatchObject({ role: 'assistant', parts: [{ type: 'text', text: 'Hello' }], usage: { inputTokens: 4, outputTokens: 1 } });
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'completed' });
    await f.run('Follow up');
    expect(f.chat.mock.calls[1]![0].messages).toEqual([
      { role: 'user', content: 'Hello there' },
      { role: 'assistant', parts: [{ type: 'text', text: 'Hello' }] },
      { role: 'user', content: 'Follow up' },
    ]);
    await expect(f.runtime.sendMessage({ threadId: 'missing', text: 'x' })).rejects.toThrow('Thread not found');
    f.runtime.stopGeneration(f.thread.id);
  });

  it('rejects unconfigured sends before writing messages or emitting run events', async () => {
    const f = setup();
    const send = () => f.runtime.sendMessage({ threadId: f.thread.id, text: 'Keep this draft' });
    f.config.inApp.matrix = matrixForTier('off');
    await expect(send()).rejects.toThrow('assistant is turned off');
    f.config.inApp.matrix = matrixForTier('unrestricted');
    f.config.model = null;
    await expect(send()).rejects.toThrow('Choose a provider and model');
    f.config.model = 'test-model';
    f.getKey.mockReturnValue(null);
    await expect(send()).rejects.toThrow('No API key');
    expect(new AgentThreadStore(directory).get(f.thread.id)?.messages).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.chat).not.toHaveBeenCalled();
    expect(f.runtime.isRunning(f.thread.id)).toBe(false);
  });

  it('executes sequential tools in one batch and feeds their results into the next turn', async () => {
    const f = setup();
    const call = tool(toolNameForAction('project.getOverview'));
    let turn = 0;
    f.setStream(async function* () {
      if (turn++ === 0) {
        yield { ...call, type: 'tool_call_end' };
        yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
      } else {
        yield { type: 'text_delta', text: 'Done' };
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
      }
    });
    const thread = await f.run();
    expect(f.beginBatch).toHaveBeenCalledOnce();
    expect(f.endBatch).toHaveBeenCalledWith('batch', expect.objectContaining({ kind: 'in-app' }));
    expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'project.getOverview', batchId: 'batch' }), expect.anything());
    expect(f.chat.mock.calls[1]![0].messages.at(-1)).toEqual({
      role: 'tool_results', results: [{ toolCallId: 'call', content: '{"title":"Project"}', isError: false }],
    });
    expect(thread.messages[1]?.parts[0]).toMatchObject({ type: 'tool_call', status: 'succeeded', result: { title: 'Project' } });
    expect(historyToProviderMessages(thread.messages)).toHaveLength(3);
  });

  it('returns tool errors to the model and allows it to recover', async () => {
    const f = setup();
    const calls = [
      tool('unknown_tool', 'unknown'),
      tool(toolNameForAction('clipboard.read'), 'excluded'),
      tool(toolNameForAction('slide.activate'), 'bad-params', { index: 'wrong' }),
    ];
    let turn = 0;
    f.setStream(async function* () {
      if (turn++ === 0) {
        for (const call of calls) yield { ...call, type: 'tool_call_end' };
        yield { type: 'done', stopReason: 'tool_use', assistant: calls };
      } else {
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Recovered' }] };
      }
    });
    const thread = await f.run();
    expect(thread.messages[1]?.parts).toMatchObject([
      { callId: 'unknown', status: 'failed', error: expect.stringContaining('Unknown tool') },
      { callId: 'excluded', status: 'denied' },
      { callId: 'bad-params', status: 'failed' },
    ]);
    expect(f.request).toHaveBeenCalledTimes(1); // Project overview only.
    const results = f.chat.mock.calls[1]![0].messages.at(-1);
    expect(results).toMatchObject({ role: 'tool_results', results: [
      { toolCallId: 'unknown', isError: true }, { toolCallId: 'excluded', isError: true }, { toolCallId: 'bad-params', isError: true },
    ] });
  });

  it.each([
    ['max_tokens', [], 'output limit'],
    ['refusal', [], 'declined'],
    ['end_turn', [], 'empty response'],
    ['other', [], 'ended unexpectedly'],
  ] as const)('surfaces incomplete provider response %s', async (reason, assistant, expected) => {
    const f = setup();
    f.setStream(async function* () { yield { type: 'done', stopReason: reason, assistant: [...assistant] }; });
    const thread = await f.run();
    expect(f.events.at(-2)).toMatchObject({ type: 'message_completed' });
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'run_error', message: expect.stringContaining(expected) }));
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'error' });
    expect(thread.messages[1]?.parts.at(-1)).toMatchObject({ type: 'error' });
  });

  it('does not execute partial tool calls after an incomplete turn or provider error', async () => {
    const f = setup();
    const call = tool(toolNameForAction('slide.take'));
    f.setStream(async function* () {
      yield { ...call, type: 'tool_call_end' };
      yield { type: 'done', stopReason: 'end_turn', assistant: [call] };
    });
    let thread = await f.run();
    expect(thread.messages[1]?.parts[0]).toMatchObject({ status: 'cancelled' });
    expect(f.beginBatch).not.toHaveBeenCalled();
    f.setStream(async function* () { yield { type: 'error', code: 'invalid_model', message: 'Unknown model' }; });
    thread = await f.run();
    expect(thread.messages.at(-1)?.parts[0]).toMatchObject({ type: 'error', code: 'invalid-model' });
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'run_error', code: 'invalid-model' }));
  });

  it.each(['max_tokens', 'refusal', 'other', 'provider_error', 'abort'] as const)(
    'never runs a partial tool after %s', async (ending) => {
      const f = setup();
      const call = tool(toolNameForAction('slide.take'));
      f.setStream(async function* () {
        yield { ...call, type: 'tool_call_end' };
        if (ending === 'abort') {
          f.runtime.stopGeneration(f.thread.id);
          yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
        } else if (ending === 'provider_error') {
          yield { type: 'error', code: 'network', message: 'Disconnected' };
        } else {
          yield { type: 'done', stopReason: ending, assistant: [call] };
        }
      });
      const thread = await f.run();
      expect(f.beginBatch).not.toHaveBeenCalled();
      expect(f.request).toHaveBeenCalledTimes(1); // Overview only.
      expect(thread.messages[1]?.parts[0]).toMatchObject({ type: 'tool_call', status: 'cancelled' });
      expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: ending === 'abort' ? 'stopped' : 'error' });
    },
  );

  it('returns broker failures to the model and continues the conversation', async () => {
    const f = setup();
    const call = tool(toolNameForAction('project.getOverview'));
    let turn = 0;
    f.request.mockResolvedValueOnce({ requestId: 'overview', outcome: 'succeeded', result: { title: 'Project' } });
    f.request.mockRejectedValueOnce(new Error('Window closed'));
    f.setStream(async function* () {
      if (turn++ === 0) {
        yield { ...call, type: 'tool_call_end' };
        yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
      } else {
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Recovered' }] };
      }
    });
    const thread = await f.run();
    expect(thread.messages[1]?.parts[0]).toMatchObject({ status: 'failed', error: 'Window closed' });
    expect(f.chat.mock.calls[1]![0].messages.at(-1)).toMatchObject({
      role: 'tool_results', results: [{ toolCallId: 'call', isError: true }],
    });
    expect(f.endBatch).toHaveBeenCalledOnce();
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'completed' });
  });

  it('records broker outcomes and scopes standing grants to the requested risk', async () => {
    const f = setup();
    f.config.inApp.matrix.broadcast = 'ask';
    const calls = ['approved', 'failed', 'denied', 'cancelled'].map((id) => tool(toolNameForAction('slide.take'), id));
    f.request.mockResolvedValueOnce({ requestId: 'overview', outcome: 'succeeded', result: {} });
    f.request.mockResolvedValueOnce({ requestId: 'approved', outcome: 'succeeded', result: 'taken', alwaysAllow: 'broadcast' });
    f.request.mockResolvedValueOnce({ requestId: 'failed', outcome: 'failed', error: 'Window closed' });
    f.request.mockResolvedValueOnce({ requestId: 'denied', outcome: 'denied', reason: 'user' });
    f.request.mockResolvedValueOnce({ requestId: 'cancelled', outcome: 'cancelled' });
    let turn = 0;
    f.setStream(async function* () {
      if (turn++ === 0) {
        for (const call of calls) yield { ...call, type: 'tool_call_end' };
        yield { type: 'done', stopReason: 'tool_use', assistant: calls };
      } else {
        yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
      }
    });
    const thread = await f.run();
    expect(thread.messages[1]?.parts).toMatchObject([
      { callId: 'approved', status: 'succeeded', result: 'taken' },
      { callId: 'failed', status: 'failed', error: 'Window closed' },
      { callId: 'denied', status: 'denied', error: 'Denied by the user (user)' },
      { callId: 'cancelled', status: 'cancelled', error: 'Cancelled' },
    ]);
    expect(f.request).toHaveBeenNthCalledWith(3, expect.objectContaining({ decision: 'auto' }), expect.anything());
  });

  it('continues when the overview or an event listener fails', async () => {
    const f = setup();
    f.request.mockRejectedValueOnce(new Error('Overview unavailable'));
    const emit = f.deps.emit;
    f.deps.emit = (event) => {
      if (event.type === 'text_delta') throw new Error('Listener disconnected');
      emit(event);
    };
    const thread = await f.run();
    expect(thread.messages[1]?.parts).toEqual([{ type: 'text', text: 'Hello' }]);
    expect(f.chat.mock.calls[0]![0].system).not.toContain('Current project:');
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'completed' });
  });

  it('marks a broker rejection during stop as cancelled', async () => {
    const f = setup();
    const call = tool(toolNameForAction('slide.take'));
    f.request.mockResolvedValueOnce({ requestId: 'overview', outcome: 'succeeded', result: {} });
    f.request.mockImplementationOnce(async () => {
      f.runtime.stopGeneration(f.thread.id);
      throw new Error('Request stopped');
    });
    f.setStream(async function* () {
      yield { ...call, type: 'tool_call_end' };
      yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
    });
    const thread = await f.run();
    expect(thread.messages[1]?.parts[0]).toMatchObject({ status: 'cancelled', error: 'Cancelled' });
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'stopped' });
    expect(f.endBatch).toHaveBeenCalledOnce();
  });

  it('omits messages containing only errors when replaying history', async () => {
    const f = setup();
    const message = f.threads.appendMessage(f.thread.id, {
      role: 'assistant', parts: [{ type: 'error', code: 'provider', message: 'Unavailable' }], usage: null,
    });
    expect(historyToProviderMessages([message])).toEqual([]);
  });

  it('continues when persisting streamed replies fails', async () => {
    const f = setup();
    vi.spyOn(f.threads, 'updateMessage').mockImplementation(() => { throw new Error('Disk unavailable'); });
    await f.run();
    expect(f.events).toContainEqual(expect.objectContaining({
      type: 'message_completed', message: expect.objectContaining({ parts: [{ type: 'text', text: 'Hello' }] }),
    }));
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'completed' });
  });

  it('rejects a second send during an active run and stops the first', async () => {
    const f = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    f.setStream(async function* () {
      await gate;
      yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
    });
    await f.runtime.sendMessage({ threadId: f.thread.id, text: 'First' });
    await expect(f.runtime.sendMessage({ threadId: f.thread.id, text: 'Second' })).rejects.toThrow('already has a reply');
    f.runtime.stopGeneration(f.thread.id);
    release();
    await vi.waitFor(() => expect(f.runtime.isRunning(f.thread.id)).toBe(false));
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'stopped' });
  });

  it('bounds repeated tool calls and handles provider exceptions', async () => {
    const f = setup();
    const call = tool(toolNameForAction('slide.take'));
    f.setStream(async function* () {
      yield { ...call, type: 'tool_call_end' };
      yield { type: 'done', stopReason: 'tool_use', assistant: [call] };
    });
    await f.run();
    expect(f.chat).toHaveBeenCalledTimes(MAX_ITERATIONS);
    expect(f.beginBatch).toHaveBeenCalledTimes(MAX_ITERATIONS);
    expect(f.endBatch).toHaveBeenCalledTimes(MAX_ITERATIONS);
    expect(f.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'max_iterations' });
    f.setStream(async function* () {
      yield { type: 'text_delta', text: 'Partial reply' };
      throw new Error('Provider crashed');
    });
    await f.run();
    expect(f.events).toContainEqual(expect.objectContaining({ type: 'run_error', code: 'internal', message: 'Provider crashed' }));
  });

  it('serialises bounded tool results and handles non-JSON values', () => {
    expect(serialiseToolResult(undefined)).toBe('null');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(serialiseToolResult(circular)).toBe('[object Object]');
    expect(serialiseToolResult('a'.repeat(102401))).toBe('a'.repeat(102400) + '[truncated]');
  });
});
