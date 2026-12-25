import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProviderAdapter } from '../../../packages/agent-host/src/providers';
import { OpenAiCompatibleAdapter } from '../../../packages/agent-host/src/providers/openai-compatible-adapter';
import { OpenAiResponsesAdapter } from '../../../packages/agent-host/src/providers/openai-responses-adapter';
import { ProviderError } from '../../../packages/agent-host/src/providers/types';
import {
  collectProviderEvents, providerHistory, providerJsonResponse, providerRequest, providerSseResponse, providerTool,
} from './fixtures/provider-stream-fixture';

const fetcher = vi.fn<(url: string | URL | Request, init?: RequestInit) => Response | Promise<Response>>();

function mockFetch(implementation: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  fetcher.mockImplementation((url, init) => implementation(String(url), init));
  return fetcher;
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe('OpenAI-compatible provider', () => {
  it('maps history, tools, parallel streamed calls and usage to the chat contract', async () => {
    const fetcher = mockFetch(() => providerSseResponse([
      { choices: [{ delta: { content: 'Hello ' }, finish_reason: null }] },
      { choices: [{ delta: { reasoning_content: 'thinking' }, finish_reason: null }] },
      { choices: [{ delta: { tool_calls: [
        { index: 1, id: 'second', function: { name: 'inspect', arguments: '{"id":' } },
        { index: 0, id: 'first', function: { name: 'inspect', arguments: '{"id":"a"}' } },
      ] }, finish_reason: null }] },
      { choices: [{ delta: { content: 'world', tool_calls: [{ index: 1, function: { arguments: '"b"}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 14, completion_tokens: 6 } }, '[DONE]',
    ]));
    const adapter = new OpenAiCompatibleAdapter('openrouter', { apiKey: 'test-key', appName: 'LumaCast', baseUrl: null });
    const events = await collectProviderEvents(adapter.chat(providerRequest({
      messages: providerHistory, tools: [providerTool], maxOutputTokens: 64,
    })));
    expect(events).toEqual([
      { type: 'text_delta', text: 'Hello ' },
      { type: 'text_delta', text: 'world' },
      { type: 'tool_call_end', id: 'first', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      { type: 'tool_call_end', id: 'second', name: 'inspect', arguments: { id: 'b' }, rawArguments: '{"id":"b"}', parseError: null },
      { type: 'usage', inputTokens: 14, outputTokens: 6 },
      { type: 'done', stopReason: 'tool_use', assistant: [
        { type: 'text', text: 'Hello world' },
        { type: 'tool_call', id: 'first', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
        { type: 'tool_call', id: 'second', name: 'inspect', arguments: { id: 'b' }, rawArguments: '{"id":"b"}', parseError: null },
      ] },
    ]);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer test-key');
    expect(headers.get('x-openrouter-title')).toBe('LumaCast');
    expect(requestBody(init)).toMatchObject({
      model: 'test-model', stream: true, max_tokens: 64, stream_options: { include_usage: true },
      provider: { require_parameters: true }, tool_choice: 'auto',
      tools: [{ type: 'function', function: { name: 'inspect', parameters: providerTool.inputSchema } }],
      messages: [
        { role: 'system', content: 'System instructions' },
        { role: 'user', content: 'Inspect both' },
        { role: 'assistant', content: 'Checking now', tool_calls: [
          { id: 'call-a', type: 'function', function: { name: 'inspect', arguments: '{"id":"a"}' } },
          { id: 'call-b', type: 'function', function: { name: 'inspect', arguments: '{"id":"b"}' } },
        ] },
        { role: 'tool', tool_call_id: 'call-a', content: 'Found A' },
        { role: 'tool', tool_call_id: 'call-b', content: 'Missing B' },
      ],
    });
  });

  it('preserves invalid and empty tool arguments and missing call metadata', async () => {
    mockFetch(() => providerSseResponse([
      { choices: [{ delta: { tool_calls: [
        { index: 0, function: { arguments: '{bad' } },
        { index: 1, function: {} },
      ] }, finish_reason: null }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'late', function: { name: 'inspect' } }] }, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ]));
    const events = await collectProviderEvents(new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events[0]).toMatchObject({ type: 'tool_call_end', id: 'late', name: 'inspect', arguments: null, rawArguments: '{bad', parseError: expect.any(String) });
    expect(events[1]).toEqual({ type: 'tool_call_end', id: 'call_1', name: '', arguments: {}, rawArguments: '', parseError: null });
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
  });

  it.each([
    ['stop', 'end_turn'], ['length', 'max_tokens'], ['content_filter', 'refusal'], ['unrecognized', 'other'],
  ])('maps finish reason %s', async (reason, expected) => {
    mockFetch(() => providerSseResponse([{ choices: [{ delta: { content: 'Text' }, finish_reason: reason }] }, '[DONE]']));
    const events = await collectProviderEvents(createProviderAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: expected, assistant: [{ type: 'text', text: 'Text' }] });
  });

  it.each([
    [[], 'Stream ended with no output'],
    [[{ choices: [{ delta: { content: 'partial' }, finish_reason: null }] }], 'Stream ended without a finish reason'],
    [[{ choices: [{ delta: {}, finish_reason: 'error' }] }], 'Provider failed during streaming'],
  ])('reports an incomplete or failed stream', async (chunks, message) => {
    mockFetch(() => providerSseResponse(chunks as unknown[]));
    const events = await collectProviderEvents(new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toEqual({ type: 'error', code: 'provider', message });
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  it('classifies rate limits, authentication, and pre-cancelled requests', async () => {
    const fetcher = mockFetch(() => providerJsonResponse({ error: { message: 'Invalid key', type: 'auth' } }, 401));
    const adapter = new OpenAiCompatibleAdapter('groq', { apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
      { type: 'error', code: 'auth', message: expect.stringContaining('Invalid key') },
    ]);
    expect(fetcher.mock.calls[0]![0]).toBe('https://api.groq.com/openai/v1/chat/completions');
    mockFetch(() => providerSseResponse([{ error: { code: 429, message: 'Slow down' } }]));
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
      { type: 'error', code: 'rate_limit', message: expect.stringContaining('Slow down') },
    ]);
    const controller = new AbortController();
    controller.abort();
    const noFetch = mockFetch(() => { throw new Error('Unexpected fetch'); });
    noFetch.mockClear();
    expect(await collectProviderEvents(adapter.chat(providerRequest({ signal: controller.signal })))).toEqual([
      { type: 'error', code: 'aborted', message: expect.any(String) },
    ]);
    expect(noFetch).not.toHaveBeenCalled();
  });

  it('times out a stalled response body and closes the stream', async () => {
    mockFetch((_url, init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n'));
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      },
    }), { headers: { 'content-type': 'text/event-stream' } }));
    const adapter = new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }, { streamIdleTimeoutMs: 25 });
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
      { type: 'text_delta', text: 'partial' },
      { type: 'error', code: 'network', message: 'Stream stalled: no data received for 25ms' },
    ]);
  });

  it('maps model catalogs and validates against the full OpenRouter catalog', async () => {
    const fetcher = mockFetch(() => providerJsonResponse({ data: [
      { id: 'anthropic/claude-sonnet:free', name: 'Anthropic: Claude Sonnet', context_length: 1000, supported_parameters: ['tools'], pricing: { prompt: '1', completion: '2' } },
      { id: 'vendor/zero', name: 'Vendor: Zero', supported_parameters: [], pricing: { prompt: '0', completion: '0' } },
      { id: 'unrecognized' },
    ] }));
    const adapter = createProviderAdapter('openrouter', { apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    const models = await adapter.listModels();
    expect(models[0]).toMatchObject({ id: 'anthropic/claude-sonnet:free', label: 'Claude Sonnet', contextWindow: 1000, supportsTools: true, isFree: true, vendor: 'anthropic' });
    expect(models[1]).toMatchObject({ supportsTools: false, isFree: true });
    expect(models[2]).toMatchObject({ contextWindow: null, supportsTools: true, isFree: false });
    expect(await adapter.validateModel(models[0]!.id)).toBe('valid');
    expect(await adapter.validateModel('missing')).toBe('not-found');
    expect(fetcher.mock.calls[0]![0]).toBe('https://openrouter.ai/api/v1/models');
  });

  it('falls back to listing when retrieval is unsupported and classifies catalog failures', async () => {
    mockFetch((url) => url.endsWith('/models')
      ? providerJsonResponse({ data: [{ id: 'unrecognized' }, { id: 'gpt-test' }] })
      : providerJsonResponse({ error: { message: 'No retrieve endpoint' } }, 404));
    const adapter = createProviderAdapter('openai-compatible', { apiKey: 'test', appName: 'LumaCast', baseUrl: 'https://example.test/v1' });
    expect(await adapter.validateModel('unrecognized')).toBe('valid');
    expect(await adapter.validateModel('missing')).toBe('not-found');
    expect(await adapter.listModels()).toEqual([
      expect.objectContaining({ id: 'unrecognized', vendor: null }),
      expect.objectContaining({ id: 'gpt-test', vendor: 'openai' }),
    ]);
    mockFetch(() => providerJsonResponse({ error: { message: 'Bad key' } }, 401));
    expect(await adapter.validateModel('missing')).toBe('unknown');
    await expect(adapter.listModels()).rejects.toMatchObject({ code: 'auth', message: expect.stringContaining('Bad key') });
    expect(() => createProviderAdapter('openai-compatible', { apiKey: 'test', appName: 'LumaCast', baseUrl: null })).toThrow(ProviderError);
  });

  it('uses provider-specific base URLs and validates direct model retrieval', async () => {
    const fetcher = mockFetch(() => providerJsonResponse({ id: 'test-model' }));
    const google = createProviderAdapter('google', { apiKey: 'test', appName: 'LumaCast', baseUrl: 'https://ignored.test' });
    expect(await google.validateModel('test-model')).toBe('valid');
    expect(fetcher.mock.calls[0]![0]).toBe('https://generativelanguage.googleapis.com/v1beta/openai/models/test-model');
    mockFetch(() => providerJsonResponse({ data: [{ id: 'unrecognized' }] }));
    expect((await google.listModels())[0]).toMatchObject({ vendor: 'google' });
    const openai = createProviderAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    expect((await openai.listModels())[0]).toMatchObject({ vendor: 'openai' });
  });
});

describe('OpenAI Responses provider', () => {
  it('maps input and streams text, tool arguments, usage and completion', async () => {
    const fetcher = mockFetch(() => providerSseResponse([
      { type: 'response.output_text.delta', delta: 'Checking' },
      { type: 'response.output_item.added', item: { type: 'function_call', id: 'item', call_id: 'call', name: 'inspect', arguments: '' } },
      { type: 'response.function_call_arguments.delta', item_id: 'item', delta: '{"id":' },
      { type: 'response.function_call_arguments.delta', item_id: 'item', delta: '"a"}' },
      { type: 'response.output_item.done', item: { type: 'function_call', id: 'item', call_id: 'call', name: 'inspect', arguments: '' } },
      { type: 'response.completed', response: { status: 'completed', output: [{ type: 'function_call', call_id: 'call', name: 'inspect', arguments: '{"id":"a"}' }], usage: { input_tokens: 8, output_tokens: 3 } } },
    ]));
    const adapter = new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: 'https://example.test/v1' });
    const events = await collectProviderEvents(adapter.chat(providerRequest({ messages: providerHistory, tools: [providerTool], maxOutputTokens: 100 })));
    expect(events).toEqual([
      { type: 'text_delta', text: 'Checking' },
      { type: 'tool_call_end', id: 'call', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      { type: 'usage', inputTokens: 8, outputTokens: 3 },
      { type: 'done', stopReason: 'tool_use', assistant: [
        { type: 'text', text: 'Checking' },
        { type: 'tool_call', id: 'call', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      ] },
    ]);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://example.test/v1/responses');
    expect(requestBody(init)).toMatchObject({
      model: 'test-model', instructions: 'System instructions', max_output_tokens: 100, tool_choice: 'auto',
      tools: [{ type: 'function', name: 'inspect', strict: false, parameters: providerTool.inputSchema }],
      input: [
        { role: 'user', content: 'Inspect both' }, { role: 'assistant', content: 'Checking now' },
        { type: 'function_call', call_id: 'call-a', name: 'inspect', arguments: '{"id":"a"}' },
        { type: 'function_call', call_id: 'call-b', name: 'inspect', arguments: '{"id":"b"}' },
        { type: 'function_call_output', call_id: 'call-a', output: 'Found A' },
        { type: 'function_call_output', call_id: 'call-b', output: 'Missing B' },
      ],
    });
  });

  it.each([
    ['max_output_tokens', 'max_tokens'], ['content_filter', 'refusal'], ['other', 'other'],
  ])('maps incomplete responses with reason %s', async (reason, expected) => {
    mockFetch(() => providerSseResponse([{ type: 'response.incomplete', response: { status: 'incomplete', output: [], incomplete_details: { reason } } }]));
    expect(await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()))).toEqual([
      { type: 'done', stopReason: expected, assistant: [] },
    ]);
  });

  it('handles failed, truncated, and unauthorized response streams', async () => {
    const adapter = new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    mockFetch(() => providerSseResponse([{ type: 'response.failed', response: { error: { message: 'Failure' } } }]));
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([{ type: 'error', code: 'provider', message: 'Failure' }]);
    mockFetch(() => providerSseResponse([]));
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([{ type: 'error', code: 'provider', message: expect.stringContaining('before completion') }]);
    mockFetch(() => providerJsonResponse({ error: { message: 'Bad key' } }, 401));
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([{ type: 'error', code: 'auth', message: expect.stringContaining('Bad key') }]);
  });
});

describe('OpenAI Responses edge cases', () => {
  it('retains invalid arguments without authorizing an orphaned call', async () => {
    mockFetch(() => providerSseResponse([
      { type: 'response.output_item.added', item: { type: 'message' } },
      { type: 'response.function_call_arguments.delta', item_id: 'unknown', delta: 'ignored' },
      { type: 'response.output_item.done', item: { type: 'message' } },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'orphan', name: 'inspect', arguments: '{bad' } },
      { type: 'response.completed', response: { status: 'completed', output: [{ type: 'function_call', call_id: 'call' }] } },
    ]));
    const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events[0]).toMatchObject({ type: 'tool_call_end', id: 'orphan', arguments: null, rawArguments: '{bad', parseError: expect.any(String) });
    expect(events[1]).toMatchObject({ type: 'done', stopReason: 'other' });
  });

  it('reports error events and failures without a message', async () => {
    const adapter = new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    mockFetch(() => providerSseResponse([{ type: 'error', message: 'Stream failed' }]));
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([{ type: 'error', code: 'provider', message: 'Stream failed' }]);
    mockFetch(() => providerSseResponse([{ type: 'response.failed', response: { error: null } }]));
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([{ type: 'error', code: 'provider', message: 'OpenCode Zen response failed' }]);
  });

  it('uses completed argument text in preference to deltas and maps completed responses', async () => {
    mockFetch(() => providerSseResponse([
      { type: 'response.output_item.added', item: { type: 'function_call', id: 'item', call_id: 'call', name: 'inspect', arguments: '' } },
      { type: 'response.function_call_arguments.delta', item_id: 'item', delta: '{"partial":true}' },
      { type: 'response.output_item.done', item: { type: 'function_call', id: 'item', call_id: 'call', name: 'inspect', arguments: '{"final":true}' } },
      { type: 'response.completed', response: { status: 'completed', output: [{ type: 'function_call', call_id: 'call', name: 'inspect', arguments: '{"final":true}' }] } },
    ]));
    expect(await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()))).toEqual([
      { type: 'tool_call_end', id: 'call', name: 'inspect', arguments: { final: true }, rawArguments: '{"final":true}', parseError: null },
      { type: 'done', stopReason: 'tool_use', assistant: [
        { type: 'tool_call', id: 'call', name: 'inspect', arguments: { final: true }, rawArguments: '{"final":true}', parseError: null },
      ] },
    ]);
  });
});

it('maps Responses calls with call IDs when item IDs are absent', async () => {
  mockFetch(() => providerSseResponse([
    { type: 'response.created' },
    { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'call', name: 'inspect' } },
    { type: 'response.function_call_arguments.delta', item_id: 'call', delta: '{"id":"a"}' },
    { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call', name: 'inspect', arguments: '' } },
    { type: 'response.completed', response: { status: 'completed', output: [{ type: 'function_call', call_id: 'call', name: 'inspect', arguments: '{"id":"a"}' }] } },
  ]));
  const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events[0]).toEqual({ type: 'tool_call_end', id: 'call', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null });
  expect(events[1]).toMatchObject({ type: 'done', stopReason: 'tool_use' });
});

it('sends null assistant content for a tool-only history turn', async () => {
  const fetcher = mockFetch(() => providerSseResponse([{ choices: [{ delta: {}, finish_reason: 'stop' }] }]));
  const messages = providerHistory.map((message) => message.role === 'assistant'
    ? { ...message, parts: message.parts.filter((part) => part.type === 'tool_call') }
    : message);
  await collectProviderEvents(new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest({ messages })));
  expect(requestBody(fetcher.mock.calls[0]![1])).toMatchObject({
    messages: [
      { role: 'system', content: 'System instructions' }, { role: 'user', content: 'Inspect both' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call-a' }, { id: 'call-b' }] },
      { role: 'tool', tool_call_id: 'call-a' }, { role: 'tool', tool_call_id: 'call-b' },
    ],
  });
});

describe('Responses tool calls with unsuccessful finishes', () => {
  const call = { type: 'function_call', id: 'item', call_id: 'call', name: 'inspect', arguments: '{}' };

  it.each([
    ['response.incomplete', 'incomplete', 'max_output_tokens', 'max_tokens'],
    ['response.incomplete', 'incomplete', 'content_filter', 'refusal'],
    ['response.incomplete', 'incomplete', 'other', 'other'],
    ['response.incomplete', 'completed', null, 'other'],
    ['response.completed', 'failed', null, 'other'],
  ])('fails closed for %s with status %s and reason %s', async (type, status, reason, expected) => {
    mockFetch(() => providerSseResponse([
      { type: 'response.output_item.done', item: call },
      { type, response: { status, output: [call], incomplete_details: { reason } } },
    ]));
    const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: expected });
  });

  it('rejects a completed response containing an incomplete call', async () => {
    const incomplete = { ...call, status: 'incomplete' };
    mockFetch(() => providerSseResponse([
      { type: 'response.output_item.done', item: incomplete },
      { type: 'response.completed', response: { status: 'completed', output: [incomplete] } },
    ]));
    const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
  });

  it('rejects a completed response containing a refusal and a call', async () => {
    mockFetch(() => providerSseResponse([
      { type: 'response.refusal.delta', delta: 'Cannot help' },
      { type: 'response.output_item.done', item: call },
      { type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', status: 'completed', content: [{ type: 'refusal', refusal: 'Cannot help' }] }, call,
      ] } },
    ]));
    const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'refusal' });
  });

  it('rejects a completed turn when one of several call items is missing its done event', async () => {
    const second = { ...call, id: 'second-item', call_id: 'second' };
    mockFetch(() => providerSseResponse([
      { type: 'response.output_item.done', item: call },
      { type: 'response.output_item.added', item: second },
      { type: 'response.completed', response: { status: 'completed', output: [call, second] } },
    ]));
    const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
  });
});

it('does not authorize a turn with malformed JSON alongside a valid call', async () => {
  mockFetch(() => providerSseResponse([
    { choices: [{ delta: { tool_calls: [
      { index: 0, id: 'valid', function: { name: 'inspect', arguments: '{}' } },
      { index: 1, id: 'broken', function: { name: 'inspect', arguments: '{bad' } },
    ] }, finish_reason: 'tool_calls' }] },
  ]));
  const events = await collectProviderEvents(new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
});

it('rejects inconsistent completed Responses metadata', async () => {
  const call = { type: 'function_call', id: 'item', call_id: 'call', name: 'inspect', arguments: '{}' };
  for (const response of [
    { status: 'completed', output: [call], incomplete_details: { reason: 'other' } },
    { status: 'completed', output: [{ ...call, arguments: '{"changed":true}' }] },
    { status: 'completed', output: [call], error: { message: 'Failed' } },
  ]) {
    mockFetch(() => providerSseResponse([
      { type: 'response.output_item.done', item: call }, { type: 'response.completed', response },
    ]));
    const events = await collectProviderEvents(new OpenAiResponsesAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
  }
});

it('does not let a later tool finish override a token limit', async () => {
  mockFetch(() => providerSseResponse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', function: { name: 'inspect', arguments: '{}' } }] }, finish_reason: 'length' }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]));
  const events = await collectProviderEvents(new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
});

it('does not authorize tool calls alongside a streamed refusal', async () => {
  mockFetch(() => providerSseResponse([
    { choices: [{ delta: { refusal: 'Cannot help' }, finish_reason: null }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', function: { name: 'inspect', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
  ]));
  const events = await collectProviderEvents(new OpenAiCompatibleAdapter('openai', { apiKey: 'test', appName: 'LumaCast', baseUrl: null }).chat(providerRequest()));
  expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'refusal' });
});
