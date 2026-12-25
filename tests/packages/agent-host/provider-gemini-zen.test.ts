import { describe, expect, it, vi } from 'vitest';
import { createProviderAdapter } from '../../../packages/agent-host/src/providers';
import { GoogleGeminiAdapter } from '../../../packages/agent-host/src/providers/google-gemini-adapter';
import { OpenCodeZenAdapter, OPENCODE_ZEN_BASE_URL } from '../../../packages/agent-host/src/providers/opencode-zen-adapter';
import type { ProviderChatRequest } from '../../../packages/agent-host/src/providers/types';
import {
  collectProviderEvents, providerHistory, providerJsonResponse, providerRequest, providerSseResponse, providerTool,
} from './fixtures/provider-stream-fixture';

const options = { apiKey: 'test-key', appName: 'LumaCast', baseUrl: 'https://example.test/zen/v1///' };

describe('OpenCode Gemini stream', () => {
  it('maps history and tool results, decodes split UTF-8 SSE frames and reports usage', async () => {
    const chunks = [
      ': heartbeat\r\ndata: {"candidates":[{"content":{"parts":[{"text":"Café "}]}}]}\r\n\r\n',
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"inspect","args":{"id":"a"}}},{"text":"done"}]},"finishReason":"STOP"}]}\n\n',
      'data: {"usageMetadata":{"promptTokenCount":11,"candidatesTokenCount":4}}',
    ].join('');
    const bytes = new TextEncoder().encode(chunks);
    const split = bytes.indexOf(0xc3) + 1;
    const fetcher = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split, split + 13));
        controller.enqueue(bytes.slice(split + 13));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } }));
    const adapter = new GoogleGeminiAdapter(options, { fetch: fetcher });
    const events = await collectProviderEvents(adapter.chat(providerRequest({
      model: 'gemini/test model', messages: providerHistory, tools: [providerTool], maxOutputTokens: 30,
    })));
    expect(events).toEqual([
      { type: 'text_delta', text: 'Café ' },
      { type: 'tool_call_end', id: 'gemini-call-0-0', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      { type: 'text_delta', text: 'done' },
      { type: 'usage', inputTokens: 11, outputTokens: 4 },
      { type: 'done', stopReason: 'tool_use', assistant: [
        { type: 'text', text: 'Café done' },
        { type: 'tool_call', id: 'gemini-call-0-0', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      ] },
    ]);
    const [url, init] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('https://example.test/zen/v1/models/gemini%2Ftest%20model:streamGenerateContent?alt=sse');
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe('test-key');
    expect(JSON.parse(String(init.body))).toEqual({
      systemInstruction: { parts: [{ text: 'System instructions' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Inspect both' }] },
        { role: 'model', parts: [
          { text: 'Checking ' }, { functionCall: { name: 'inspect', args: { id: 'a' } } },
          { text: 'now' }, { functionCall: { name: 'inspect', args: { id: 'b' } } },
        ] },
        { role: 'user', parts: [
          { functionResponse: { name: 'inspect', response: { result: 'Found A' } } },
          { functionResponse: { name: 'inspect', response: { result: 'Missing B' } } },
        ] },
      ],
      tools: [{ functionDeclarations: [{ name: 'inspect', description: 'Inspect the current item', parametersJsonSchema: providerTool.inputSchema }] }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: { maxOutputTokens: 30 },
    });
  });

  it.each([
    ['STOP', 'end_turn'], ['MAX_TOKENS', 'max_tokens'], ['SAFETY', 'refusal'],
    ['BLOCKLIST', 'refusal'], ['PROHIBITED_CONTENT', 'refusal'], ['OTHER', 'other'],
  ])('maps %s finish reasons', async (finishReason, expected) => {
    const fetcher = vi.fn(async () => providerSseResponse([{ candidates: [{ finishReason }] }, '[DONE]']));
    const events = await collectProviderEvents(new GoogleGeminiAdapter(options, { fetch: fetcher }).chat(providerRequest()));
    expect(events).toEqual([{ type: 'done', stopReason: expected, assistant: [] }]);
  });

  it.each([
    [401, 'auth'], [403, 'auth'], [404, 'invalid_model'], [429, 'rate_limit'], [500, 'provider'],
  ])('maps HTTP %s to the provider error contract', async (status, code) => {
    const fetcher = vi.fn(async () => new Response('Failure', { status: status as number }));
    expect(await collectProviderEvents(new GoogleGeminiAdapter(options, { fetch: fetcher }).chat(providerRequest()))).toEqual([
      { type: 'error', code, message: 'Failure' },
    ]);
  });

  it('reports network errors, timeout and cancellation separately', async () => {
    const network = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => { throw new Error('offline'); }) });
    expect(await collectProviderEvents(network.chat(providerRequest()))).toEqual([{ type: 'error', code: 'network', message: 'offline' }]);

    const waitForAbort = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = init!.signal!;
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const timeout = new GoogleGeminiAdapter(options, { fetch: waitForAbort, requestTimeoutMs: 10 });
    expect(await collectProviderEvents(timeout.chat(providerRequest()))).toEqual([
      { type: 'error', code: 'network', message: 'Request timed out after 10ms' },
    ]);
    const controller = new AbortController();
    controller.abort(new Error('Cancelled'));
    expect(await collectProviderEvents(timeout.chat(providerRequest({ signal: controller.signal })))).toEqual([
      { type: 'error', code: 'aborted', message: 'Cancelled' },
    ]);
  });

  it.each([
    [providerSseResponse([{ error: { message: 'Provider says no' } }]), 'Provider says no'],
    [providerSseResponse(['not json']), expect.any(String)],
    [providerSseResponse([{ candidates: [{ content: { parts: [{ text: 'partial' }] } }] }]), 'OpenCode Zen Gemini stream ended before completion'],
    [new Response(null), 'Gemini returned an empty response body'],
  ])('reports stream errors and truncation', async (response, message) => {
    const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => response as Response) });
    expect((await collectProviderEvents(adapter.chat(providerRequest()))).at(-1)).toEqual({ type: 'error', code: 'provider', message });
  });

  it('cancels the response body when a stream reports an error', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"error":{"message":"Stopped"}}\n\n'));
      },
      cancel,
    });
    const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => new Response(body)) });
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([{ type: 'error', code: 'provider', message: 'Stopped' }]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });
});

describe('OpenCode Zen catalog and routing', () => {
  it('merges catalog metadata, sorts labels, caches metadata and validates live IDs', async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes('models.dev')) return providerJsonResponse({ opencode: { models: {
        'gpt-test': { name: 'GPT 10', tool_call: false, limit: { context: 100, output: 20 }, cost: { input: 0, output: 0 }, provider: { npm: '@ai-sdk/openai' } },
        'claude-test': { name: 'Claude 2', tool_call: true, limit: { context: 'bad', output: 10 } },
      } } });
      expect(String(url)).toBe('https://example.test/zen/v1/models');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key');
      return providerJsonResponse({ data: [{ id: 'gpt-test' }, { id: 'claude-test' }, { id: 'big-pickle' }, { id: 'some-free' }, {}, null, { id: ' ' }] });
    });
    const adapter = new OpenCodeZenAdapter(options, { fetch: fetcher });
    const models = await adapter.listModels();
    expect(models.map((model) => model.label)).toEqual(['Big Pickle', 'Claude 2', 'GPT 10', 'Some Free']);
    expect(models.find((model) => model.id === 'gpt-test')).toMatchObject({
      contextWindow: 100, maxOutputTokens: 20, supportsTools: false, isFree: true, vendor: 'openai',
    });
    expect(models.find((model) => model.id === 'claude-test')).toMatchObject({ contextWindow: null, maxOutputTokens: 10, supportsTools: true });
    expect(models.filter((model) => model.isFree).map((model) => model.id)).toEqual(['big-pickle', 'gpt-test', 'some-free']);
    expect(await adapter.validateModel('claude-test')).toBe('valid');
    expect(await adapter.validateModel('missing')).toBe('not-found');
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes('models.dev'))).toHaveLength(1);
  });

  it.each([
    ['gpt-test', 'responses'], ['grok-test', 'responses'], ['muse-test', 'responses'],
    ['claude-test', 'messages'], ['qwen-test', 'messages'], ['gemini-test', 'gemini'], ['other', 'chat-completions'],
  ])('routes %s by family when metadata is unavailable', async (model, protocol) => {
    const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
    const createDelegate = vi.fn((_protocol: string, _options: { apiKey: string; baseUrl: string | null }) => ({
      async *chat(_request: ProviderChatRequest) { yield { type: 'done' as const, stopReason: 'end_turn' as const, assistant: [] }; },
    }));
    const adapter = new OpenCodeZenAdapter(options, { fetch: fetcher, createDelegate });
    const request = providerRequest({ model });
    expect(await collectProviderEvents(adapter.chat(request))).toEqual([{ type: 'done', stopReason: 'end_turn', assistant: [] }]);
    expect(createDelegate).toHaveBeenCalledWith(protocol, { apiKey: 'test-key', appName: 'LumaCast', baseUrl: 'https://example.test/zen/v1' });
  });

  it.each([
    ['@ai-sdk/openai', 'responses'], ['@ai-sdk/anthropic', 'messages'], ['@ai-sdk/google', 'gemini'], ['unknown', 'chat-completions'],
  ])('uses provider metadata %s to select the wire protocol', async (npm, protocol) => {
    const fetcher = vi.fn(async () => providerJsonResponse({ opencode: { models: { 'custom-id': { provider: { npm } } } } }));
    const createDelegate = vi.fn(() => ({
      async *chat() { yield { type: 'done' as const, stopReason: 'end_turn' as const, assistant: [] }; },
    }));
    const adapter = new OpenCodeZenAdapter({ apiKey: 'test', appName: 'LumaCast', baseUrl: '  ' }, { fetch: fetcher, createDelegate });
    await collectProviderEvents(adapter.chat(providerRequest({ model: 'custom-id' })));
    expect(createDelegate).toHaveBeenCalledWith(protocol, { apiKey: 'test', appName: 'LumaCast', baseUrl: OPENCODE_ZEN_BASE_URL });
  });

  it.each([
    [401, 'auth'], [403, 'auth'], [429, 'rate_limit'], [500, 'provider'],
  ])('classifies catalog HTTP %s', async (status, code) => {
    const adapter = new OpenCodeZenAdapter(options, { fetch: vi.fn(async () => new Response(null, { status: status as number })) });
    await expect(adapter.listModels()).rejects.toMatchObject({ code });
    expect(await adapter.validateModel('x')).toBe('unknown');
  });

  it('falls back on metadata failures and reports invalid catalogs and network failures', async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => String(url).includes('models.dev')
      ? Promise.reject(new Error('offline metadata'))
      : providerJsonResponse({ data: [{ id: 'gemini-2-fast' }] }));
    const adapter = new OpenCodeZenAdapter(options, { fetch: fetcher });
    expect(await adapter.listModels()).toEqual([expect.objectContaining({ id: 'gemini-2-fast', label: 'Gemini 2 Fast', supportsTools: true })]);

    for (const body of ['not-json', 'null', '{"data":{}}']) {
      const invalid = new OpenCodeZenAdapter(options, { fetch: vi.fn(async () => new Response(body)) });
      await expect(invalid.listModels()).rejects.toMatchObject({ code: 'provider' });
    }
    const offline = new OpenCodeZenAdapter(options, { fetch: vi.fn(async () => { throw new Error('offline'); }) });
    await expect(offline.listModels()).rejects.toMatchObject({ code: 'network', message: 'offline' });
  });

  it('reports cancellation during metadata loading as a terminal stream event', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      controller.abort(new Error('Cancelled'));
      throw init?.signal?.reason;
    });
    const adapter = new OpenCodeZenAdapter(options, { fetch: fetcher });
    expect(await collectProviderEvents(adapter.chat(providerRequest({ signal: controller.signal })))).toEqual([
      { type: 'error', code: 'aborted', message: expect.stringContaining('cancelled') },
    ]);
  });
});

describe('OpenCode delegate integration', () => {
  it.each([
    ['gpt-test', '/responses', { type: 'response.completed', response: { status: 'completed', output: [] } }],
    ['claude-test', '/v1/messages', null],
    ['gemini-test', '/models/gemini-test:streamGenerateContent?alt=sse', { candidates: [{ finishReason: 'STOP' }] }],
    ['other-test', '/chat/completions', { choices: [{ delta: {}, finish_reason: 'stop' }] }],
  ])('uses the real %s delegate with the configured base URL', async (model, endpoint, event) => {
    const metadata = vi.fn(async () => new Response(null, { status: 503 }));
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      if (model === 'claude-test') {
        return providerSseResponse([
          { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } },
          { type: 'message_stop' },
        ], true);
      }
      return providerSseResponse([event, '[DONE]']);
    });
    vi.stubGlobal('fetch', fetcher);
    try {
      const adapter = new OpenCodeZenAdapter(options, { fetch: metadata });
      const events = await collectProviderEvents(adapter.chat(providerRequest({ model: model as string })));
      expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn', assistant: [] });
      const url = String(fetcher.mock.calls[0]?.[0]);
      expect(url).toBe(model === 'claude-test'
        ? 'https://example.test/zen/v1/messages'
        : `https://example.test/zen/v1${String(endpoint)}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('converts delegate construction and iteration failures into terminal events', async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
    const construction = new OpenCodeZenAdapter(options, {
      fetch: fetcher, createDelegate: () => { throw new Error('Cannot construct'); },
    });
    expect(await collectProviderEvents(construction.chat(providerRequest()))).toEqual([
      { type: 'error', code: 'provider', message: 'Cannot construct' },
    ]);
    const iteration = new OpenCodeZenAdapter(options, {
      fetch: fetcher, createDelegate: () => ({
        async *chat() { yield { type: 'text_delta', text: 'partial' } as const; throw 'connection lost'; },
      }),
    });
    expect(await collectProviderEvents(iteration.chat(providerRequest()))).toEqual([
      { type: 'text_delta', text: 'partial' }, { type: 'error', code: 'provider', message: 'connection lost' },
    ]);
  });

  it('distinguishes cancellation and timeout while reading catalog bodies', async () => {
    const controller = new AbortController();
    const aborting = new OpenCodeZenAdapter(options, {
      fetch: vi.fn(async () => new Response(new ReadableStream({
        start(stream) { controller.abort(new Error('Stop')); stream.error(new Error('Stop')); },
      }))),
    });
    await expect(aborting.listModels(controller.signal)).rejects.toMatchObject({ code: 'aborted', message: 'Stop' });

    const stalled = new OpenCodeZenAdapter(options, {
      requestTimeoutMs: 10,
      fetch: vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({
        start(stream) { init?.signal?.addEventListener('abort', () => stream.error(init.signal?.reason), { once: true }); },
      }))),
    });
    await expect(stalled.listModels()).rejects.toMatchObject({ code: 'network', message: 'Request timed out after 10ms' });
  });
});

describe('Gemini stream lifecycle', () => {
  it('releases the request deadline when a consumer stops after a fetch error', async () => {
    vi.useFakeTimers();
    try {
      const input = new AbortController();
      let forwarded: AbortSignal | undefined;
      const adapter = new GoogleGeminiAdapter(options, {
        fetch: vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          forwarded = init?.signal ?? undefined;
          throw new Error('offline');
        }),
      });
      const iterator = adapter.chat(providerRequest({ signal: input.signal }))[Symbol.asyncIterator]();
      expect((await iterator.next()).value).toEqual({ type: 'error', code: 'network', message: 'offline' });
      await iterator.return?.();
      expect(vi.getTimerCount()).toBe(0);
      input.abort();
      expect(forwarded?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles empty HTTP errors and failures reading the error body', async () => {
    const empty = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => new Response(null, { status: 429 })) });
    expect(await collectProviderEvents(empty.chat(providerRequest()))).toEqual([{ type: 'error', code: 'rate_limit', message: 'HTTP 429' }]);
    const broken = new GoogleGeminiAdapter(options, {
      fetch: vi.fn(async () => new Response(new ReadableStream({
        start(stream) { stream.error(new Error('Body failed')); },
      }), { status: 500 })),
    });
    expect(await collectProviderEvents(broken.chat(providerRequest()))).toEqual([{ type: 'error', code: 'provider', message: 'Body failed' }]);
  });

  it('cancels an open body when the consumer stops after a text delta', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('data: {"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}\n\n'));
      },
      cancel,
    });
    const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => new Response(body)) });
    const iterator = adapter.chat(providerRequest())[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: 'text_delta', text: 'partial' });
    await iterator.return?.();
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });
});

it('creates an OpenCode adapter with the default Anthropic endpoint', async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL) => String(url).includes('models.dev')
    ? providerJsonResponse({ opencode: { models: {} } })
    : providerSseResponse([
      { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } },
      { type: 'message_stop' },
    ], true));
  vi.stubGlobal('fetch', fetcher);
  try {
    const adapter = createProviderAdapter('opencode', { apiKey: 'test', appName: 'LumaCast', baseUrl: null });
    expect(adapter.id).toBe('opencode');
    const events = await collectProviderEvents(adapter.chat(providerRequest({ model: 'claude-test' })));
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'end_turn', assistant: [] });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://models.dev/api.json', 'https://opencode.ai/zen/v1/messages',
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('times out a Gemini stream while reading the body', async () => {
  const adapter = new GoogleGeminiAdapter(options, {
    requestTimeoutMs: 10,
    fetch: vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('data: {"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}\n\n'));
        init?.signal?.addEventListener('abort', () => stream.error(init.signal?.reason), { once: true });
      },
    }))),
  });
  expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
    { type: 'text_delta', text: 'partial' },
    { type: 'error', code: 'network', message: 'Request timed out after 10ms' },
  ]);
});

it('maps blocked Gemini prompts to a refusal', async () => {
  const adapter = new GoogleGeminiAdapter(options, {
    fetch: vi.fn(async () => providerSseResponse([{ promptFeedback: { blockReason: 'SAFETY' } }])),
  });
  expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
    { type: 'done', stopReason: 'refusal', assistant: [] },
  ]);
});

it('closes an open Gemini stream at its completion sentinel', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('data: {"candidates":[{"finishReason":"STOP"}]}\n\ndata: [DONE]\n\n'));
    },
    cancel,
  });
  const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => new Response(body)) });
  expect(await collectProviderEvents(adapter.chat(providerRequest()))).toEqual([
    { type: 'done', stopReason: 'end_turn', assistant: [] },
  ]);
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

describe('Gemini tool calls with unsuccessful finishes', () => {
  it.each([
    ['MAX_TOKENS', 'max_tokens'], ['SAFETY', 'refusal'], ['BLOCKLIST', 'refusal'],
    ['PROHIBITED_CONTENT', 'refusal'], ['MALFORMED_FUNCTION_CALL', 'other'],
  ])('never authorizes tool calls after %s', async (finishReason, expected) => {
    const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => providerSseResponse([
      { candidates: [{ content: { parts: [{ functionCall: { name: 'inspect', args: {} } }] }, finishReason }] },
    ])) });
    const events = await collectProviderEvents(adapter.chat(providerRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: expected });
  });

  it('does not let a later STOP override an earlier safety finish', async () => {
    const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => providerSseResponse([
      { candidates: [{ finishReason: 'SAFETY' }] },
      { candidates: [{ content: { parts: [{ functionCall: { name: 'inspect', args: {} } }] }, finishReason: 'STOP' }] },
    ])) });
    expect((await collectProviderEvents(adapter.chat(providerRequest()))).at(-1)).toMatchObject({ type: 'done', stopReason: 'refusal' });
  });
});

describe('OpenCode optional metadata retry', () => {
  it('backs off failed enrichment across chat turns and retries within a bounded delay', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
      const createDelegate = vi.fn(() => ({
        async *chat() { yield { type: 'done' as const, stopReason: 'end_turn' as const, assistant: [] }; },
      }));
      const adapter = new OpenCodeZenAdapter(options, { fetch: fetcher, createDelegate });
      const chat = () => collectProviderEvents(adapter.chat(providerRequest({ model: 'gpt-test' })));
      expect(await chat()).toEqual([{ type: 'done', stopReason: 'end_turn', assistant: [] }]);
      await chat();
      expect(fetcher).toHaveBeenCalledTimes(1);
      for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
        const before = fetcher.mock.calls.length;
        vi.advanceTimersByTime(delay - 1);
        await chat();
        expect(fetcher).toHaveBeenCalledTimes(before);
        vi.advanceTimersByTime(1);
        await chat();
        expect(fetcher).toHaveBeenCalledTimes(before + 1);
      }
      fetcher.mockImplementation(async () => providerJsonResponse({ opencode: { models: {
        'gpt-test': { provider: { npm: '@ai-sdk/anthropic' } },
      } } }));
      vi.advanceTimersByTime(30_000);
      await chat();
      expect(createDelegate).toHaveBeenLastCalledWith('messages', expect.anything());
      const loadedCount = fetcher.mock.calls.length;
      vi.advanceTimersByTime(60_000);
      await chat();
      expect(fetcher).toHaveBeenCalledTimes(loadedCount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never caches cancellation as a metadata failure', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async () => {
      if (fetcher.mock.calls.length === 1) {
        controller.abort();
        throw new Error('Cancelled');
      }
      return providerJsonResponse({ opencode: { models: {} } });
    });
    const createDelegate = vi.fn(() => ({
      async *chat() { yield { type: 'done' as const, stopReason: 'end_turn' as const, assistant: [] }; },
    }));
    const adapter = new OpenCodeZenAdapter(options, { fetch: fetcher, createDelegate });
    expect(await collectProviderEvents(adapter.chat(providerRequest({ signal: controller.signal })))).toMatchObject([
      { type: 'error', code: 'aborted' },
    ]);
    expect(await collectProviderEvents(adapter.chat(providerRequest()))).toMatchObject([{ type: 'done' }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

it('does not authorize calls after an uninformative Gemini error', async () => {
  const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => providerSseResponse([
    { candidates: [{ content: { parts: [{ functionCall: { name: 'inspect', args: {} } }] }, finishReason: 'STOP' }] },
    { error: { code: 500 } },
  ])) });
  expect((await collectProviderEvents(adapter.chat(providerRequest()))).at(-1)).toMatchObject({ type: 'error', code: 'provider' });
});

it('does not combine tool calls from alternative Gemini candidates', async () => {
  const candidate = { content: { parts: [{ functionCall: { name: 'inspect', args: {} } }] }, finishReason: 'STOP' };
  const adapter = new GoogleGeminiAdapter(options, { fetch: vi.fn(async () => providerSseResponse([
    { candidates: [{ ...candidate, index: 0 }, { ...candidate, index: 1 }] },
  ])) });
  expect((await collectProviderEvents(adapter.chat(providerRequest()))).at(-1)).toMatchObject({ type: 'done', stopReason: 'other' });
});
