import type { Id } from '@lumacast/kernel';
import { createDefaultAgentConfig, type AgentMessage, type AgentThread, type AgentThreadEvent } from '@lumacast/agent-model';
import { toolNameForAction } from '@lumacast/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAST_ASSISTANT, createCastTools } from '../../../apps/cast/main/agent/cast-tools';
import { AgentRuntime } from '../../../packages/agent-host/src/agent-runtime';
import { AnthropicAdapter } from '../../../packages/agent-host/src/providers/anthropic-adapter';
import { GoogleGeminiAdapter } from '../../../packages/agent-host/src/providers/google-gemini-adapter';
import { OpenAiCompatibleAdapter } from '../../../packages/agent-host/src/providers/openai-compatible-adapter';
import { OpenAiResponsesAdapter } from '../../../packages/agent-host/src/providers/openai-responses-adapter';
import { providerSseResponse } from '../../packages/agent-host/fixtures/provider-stream-fixture';

const name = toolNameForAction('project.getOverview');
const options = { apiKey: 'test-key', appName: 'LumaCast', baseUrl: null };

type ChatAdapter = Pick<OpenAiResponsesAdapter, 'chat'>;

function createStreamAdapter(kind: string, success: boolean): ChatAdapter {
  const call = { type: 'function_call', id: 'item', call_id: 'call', name, arguments: '{}' };
  if (kind === 'gemini') {
    return new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => providerSseResponse([
      { candidates: [{ content: { parts: [{ functionCall: { name, args: {} } }] }, finishReason: success ? 'STOP' : 'SAFETY' }] },
    ])) });
  }
  if (kind === 'responses') {
    vi.stubGlobal('fetch', vi.fn(async () => providerSseResponse([
      { type: 'response.output_item.done', item: call },
      { type: success ? 'response.completed' : 'response.incomplete', response: {
        status: success ? 'completed' : 'incomplete',
        incomplete_details: success ? null : { reason: 'max_output_tokens' }, output: [call],
      } },
    ])));
    return new OpenAiResponsesAdapter(options);
  }
  if (kind === 'anthropic') {
    vi.stubGlobal('fetch', vi.fn(async () => providerSseResponse([
      { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'first', name, input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
      { type: 'content_block_stop', index: 0 },
      ...(success ? [] : [{ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'second', name, input: {} } }]),
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ], true)));
    return new AnthropicAdapter(options);
  }
  vi.stubGlobal('fetch', vi.fn(async () => providerSseResponse([
    { choices: [{ delta: { tool_calls: [
      { index: 0, id: 'first', function: { name, arguments: '{}' } },
      ...(success ? [] : [{ index: 1, id: 'second', function: { name, arguments: '{bad' } }]),
    ] }, finish_reason: 'tool_calls' }] },
  ])));
  return new OpenAiCompatibleAdapter('openai', options);
}

async function runTurn(kind: string, success: boolean) {
  const threadId = 'thread' as Id;
  const config = createDefaultAgentConfig();
  config.provider = 'opencode';
  config.model = 'test-model';
  const thread: AgentThread = {
    id: threadId, title: 'Test', createdAt: '', updatedAt: '', messageCount: 0,
    provider: null, model: null, messages: [],
  };
  const events: AgentThreadEvent[] = [];
  const request = vi.fn(async () => ({ requestId: 'request', outcome: 'succeeded' as const, result: {} }));
  const beginBatch = vi.fn(() => 'batch');
  const adapter = createStreamAdapter(kind, success);
  let turn = 0;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const runtime = new AgentRuntime({
    configStore: { load: () => config, setPermissions: () => config },
    connections: { resolve: async () => ({ kind: 'key', apiKey: 'test-key' }), report: () => {}, takesPictures: async () => null },
    attachments: { get: () => [], discard: () => {} },
    openChatSession: async () => { throw new Error('Not used with a key'); },
    threadStore: {
      get: () => thread,
      appendMessage: (_id, message: Omit<AgentMessage, 'id' | 'createdAt'>) => {
        const full = { ...message, id: `message-${thread.messages.length}` as Id, createdAt: '' };
        thread.messages.push(full);
        return full;
      },
      updateMessage: (_id, id, patch) => {
        const message = thread.messages.find((item) => item.id === id)!;
        Object.assign(message, patch);
        return message;
      },
      removeMessagesAfter: () => {},
      savePicture: () => { throw new Error('No pictures here'); }, readPicture: () => null, removePicture: () => {},
    },
    app: CAST_ASSISTANT,
    tools: createCastTools({ request, beginBatch, endBatch: () => {} }, { load: () => config }),
    createAdapter: () => ({
      id: 'opencode', listModels: async () => [], validateModel: async () => 'unknown',
      chat: (input) => {
        if (turn++ === 0) return adapter.chat(input);
        return (async function* () {
          yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] } as const;
        })();
      },
    }),
    emit: (event) => {
      events.push(event);
      if (event.type === 'run_finished') finish();
    },
  });
  await runtime.sendMessage({ threadId, text: 'Inspect' });
  await finished;
  return { beginBatch, request, events };
}

afterEach(() => vi.unstubAllGlobals());

describe('provider output at the runtime action boundary', () => {
  it.each(['gemini', 'responses', 'anthropic', 'compatible'])('blocks %s actions from an unsuccessful turn', async (kind) => {
    const result = await runTurn(kind, false);
    expect(result.beginBatch).not.toHaveBeenCalled();
    expect(result.request).toHaveBeenCalledTimes(1);
    expect(result.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'error' });
  });

  it.each(['gemini', 'responses', 'anthropic', 'compatible'])('runs %s actions after a complete turn', async (kind) => {
    const result = await runTurn(kind, true);
    expect(result.beginBatch).toHaveBeenCalledOnce();
    expect(result.request).toHaveBeenCalledTimes(2);
    expect(result.request).toHaveBeenLastCalledWith(expect.objectContaining({ actionId: 'project.getOverview', batchId: 'batch' }), expect.anything());
    expect(result.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'completed' });
  });
});
