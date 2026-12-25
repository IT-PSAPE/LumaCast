import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicAdapter } from '../../../packages/agent-host/src/providers/anthropic-adapter';
import { createProviderAdapter } from '../../../packages/agent-host/src/providers';
import {
  collectProviderEvents, providerHistory, providerJsonResponse, providerRequest, providerSseResponse, providerTool,
} from './fixtures/provider-stream-fixture';

const fetcher = vi.fn<(url: string | URL | Request, init?: RequestInit) => Response | Promise<Response>>();

beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

function anthropicStream(reason: string) {
  return providerSseResponse([
    { type: 'message_start', message: {
      id: 'msg', type: 'message', role: 'assistant', model: 'test-model', content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
    } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call-a', name: 'inspect', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"id":' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { input_tokens: 10, output_tokens: 4 } },
    { type: 'message_stop' },
  ], true);
}

describe('Anthropic provider', () => {
  it('maps parallel history and streams text, tool arguments and usage', async () => {
    fetcher.mockImplementation(() => anthropicStream('tool_use'));
    const adapter = createProviderAdapter('anthropic', { apiKey: 'test-key', appName: 'LumaCast', baseUrl: 'https://example.test' });
    const events = await collectProviderEvents(adapter.chat(providerRequest({
      messages: providerHistory, tools: [providerTool], maxOutputTokens: 40,
    })));
    expect(events).toEqual([
      { type: 'text_delta', text: 'Checking' },
      { type: 'tool_call_end', id: 'call-a', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      { type: 'usage', inputTokens: 10, outputTokens: 4 },
      { type: 'done', stopReason: 'tool_use', assistant: [
        { type: 'text', text: 'Checking' },
        { type: 'tool_call', id: 'call-a', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      ] },
    ]);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://example.test/v1/messages');
    expect(new Headers(init?.headers).get('x-api-key')).toBe('test-key');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'test-model', system: 'System instructions', max_tokens: 40, stream: true,
      cache_control: { type: 'ephemeral' }, tool_choice: { type: 'auto' },
      tools: [{ name: 'inspect', description: 'Inspect the current item', input_schema: providerTool.inputSchema }],
      messages: [
        { role: 'user', content: 'Inspect both' },
        { role: 'assistant', content: [
          { type: 'text', text: 'Checking ' }, { type: 'tool_use', id: 'call-a', name: 'inspect', input: { id: 'a' } },
          { type: 'text', text: 'now' }, { type: 'tool_use', id: 'call-b', name: 'inspect', input: { id: 'b' } },
        ] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'call-a', content: 'Found A', is_error: false },
          { type: 'tool_result', tool_use_id: 'call-b', content: 'Missing B', is_error: true },
        ] },
      ],
    });
  });

  it.each([
    ['end_turn', 'end_turn'], ['max_tokens', 'max_tokens'], ['refusal', 'refusal'], ['pause_turn', 'other'],
  ])('maps %s stop reasons', async (reason, expected) => {
    fetcher.mockImplementation(() => anthropicStream(reason));
    const adapter = new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    expect((await collectProviderEvents(adapter.chat(providerRequest()))).at(-1)).toMatchObject({ type: 'done', stopReason: expected });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body)) as Record<string, unknown>;
    expect(body.max_tokens).toBe(8192);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('maps refusal explanations and ignores non-text thinking blocks', async () => {
    fetcher.mockImplementation(() => providerSseResponse([
      { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model: 'test', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { explanation: 'Cannot help' } }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ], true));
    expect(await collectProviderEvents(new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()))).toEqual([
      { type: 'usage', inputTokens: null, outputTokens: 2 },
      { type: 'text_delta', text: 'Cannot help' },
      { type: 'done', stopReason: 'refusal', assistant: [] },
    ]);
  });

  it('lists and validates models, classifying API failures', async () => {
    fetcher.mockImplementation((url) => String(url).includes('/models/test')
      ? providerJsonResponse({ id: 'test' })
      : String(url).includes('/models/missing')
        ? providerJsonResponse({ error: { message: 'Not found' } }, 404)
        : String(url).includes('/models/denied')
          ? providerJsonResponse({ error: { message: 'Unauthorized' } }, 401)
          : providerJsonResponse({ data: [{ id: 'test', display_name: 'Test', max_input_tokens: 100, max_tokens: 20 }], has_more: false }));
    const adapter = new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    expect(await adapter.listModels()).toEqual([{
      id: 'test', label: 'Test', contextWindow: 100, maxOutputTokens: 20, supportsTools: true, isFree: false, vendor: 'anthropic',
    }]);
    expect(await adapter.validateModel('test')).toBe('valid');
    expect(await adapter.validateModel('missing')).toBe('not-found');
    expect(await adapter.validateModel('denied')).toBe('unknown');
    fetcher.mockImplementation(() => providerJsonResponse({ error: { message: 'Unauthorized' } }, 401));
    await expect(adapter.listModels()).rejects.toMatchObject({ code: 'auth', message: expect.stringContaining('Unauthorized') });
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
      { type: 'error', code: 'auth', message: expect.stringContaining('Unauthorized') },
    ]);
  });

  it('reports stream cancellation as a single error', async () => {
    const controller = new AbortController();
    controller.abort();
    fetcher.mockImplementation(() => { throw new Error('Unexpected fetch'); });
    const events = await collectProviderEvents(new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest({ signal: controller.signal })));
    expect(events).toEqual([{ type: 'error', code: 'aborted', message: expect.any(String) }]);
  });
});

it('rejects a tool block without its stop event', async () => {
  fetcher.mockImplementation(() => providerSseResponse([
    { type: 'message_start', message: {
      id: 'msg', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 },
    } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: 'inspect', input: { id: 'a' } } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ], true));
  const events = await collectProviderEvents(new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events.at(-1)).toEqual({ type: 'error', code: 'provider', message: expect.stringContaining('incomplete tool') });
});

it('rejects an entire turn when a later tool block never stops', async () => {
  fetcher.mockImplementation(() => providerSseResponse([
    { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'first', name: 'inspect', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'second', name: 'inspect', input: {} } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ], true));
  const events = await collectProviderEvents(new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events.some((event) => event.type === 'tool_call_end')).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: 'error', code: 'provider', message: expect.stringContaining('incomplete tool') });
  expect(events.some((event) => event.type === 'done')).toBe(false);
});

it.each([['max_tokens', 'max_tokens'], ['refusal', 'refusal'], ['pause_turn', 'other']])(
  'does not request execution for a tool followed by %s', async (reason, expected) => {
    fetcher.mockImplementation(() => anthropicStream(reason));
    const events = await collectProviderEvents(new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.some((event) => event.type === 'tool_call_end')).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: expected });
  },
);

it('does not authorize a turn with malformed tool JSON', async () => {
  fetcher.mockImplementation(() => providerSseResponse([
    { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: 'inspect', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{bad' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ], true));
  const events = await collectProviderEvents(new AnthropicAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
});
