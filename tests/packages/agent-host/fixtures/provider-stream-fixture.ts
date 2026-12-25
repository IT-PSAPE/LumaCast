import type { ProviderChatRequest, ProviderStreamEvent } from '../../../../packages/agent-host/src/providers/types';

export function providerRequest(overrides: Partial<ProviderChatRequest> = {}): ProviderChatRequest {
  return {
    model: 'test-model',
    system: 'System instructions',
    messages: [{ role: 'user', content: 'Hello' }],
    tools: [],
    maxOutputTokens: null,
    signal: new AbortController().signal,
    ...overrides,
  };
}

export async function collectProviderEvents(stream: AsyncIterable<ProviderStreamEvent>): Promise<ProviderStreamEvent[]> {
  const events: ProviderStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

export function providerJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export function providerSseResponse(events: unknown[], named = false): Response {
  const body = events.map((event) => {
    const name = named && event && typeof event === 'object' && 'type' in event ? `event: ${String(event.type)}\n` : '';
    return `${name}data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`;
  }).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

export const providerTool = {
  name: 'inspect',
  description: 'Inspect the current item',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
};

export const providerHistory: ProviderChatRequest['messages'] = [
  { role: 'user', content: 'Inspect both' },
  {
    role: 'assistant',
    parts: [
      { type: 'text', text: 'Checking ' },
      { type: 'tool_call', id: 'call-a', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null },
      { type: 'text', text: 'now' },
      { type: 'tool_call', id: 'call-b', name: 'inspect', arguments: { id: 'b' }, rawArguments: '{"id":"b"}', parseError: null },
    ],
  },
  {
    role: 'tool_results',
    results: [
      { toolCallId: 'call-a', content: 'Found A', isError: false },
      { toolCallId: 'call-b', content: 'Missing B', isError: true },
    ],
  },
];
