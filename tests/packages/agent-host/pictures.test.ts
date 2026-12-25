// Pictures from the message or a tool all the way to each provider, against a
// server on this machine, and into and out of the saved thread.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AgentMessage, AgentModelInfo, AgentThreadEvent } from '@lumacast/agent-model';
import { createAgentRules, createDefaultAgentConfig } from '@lumacast/agent-model';
import type { Id } from '@lumacast/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntime, limitPictures, NO_PICTURES } from '../../../packages/agent-host/src/agent-runtime';
import { AgentAttachmentStore } from '../../../packages/agent-host/src/attachment-store';
import { toHistoryItems } from '../../../packages/agent-host/src/provider-apps/codex-app';
import { createProviderAdapter, type ProviderMessage, type ProviderPicture } from '../../../packages/agent-host/src/providers';
import { OpenAiResponsesAdapter } from '../../../packages/agent-host/src/providers/openai-responses-adapter';
import { refusesPictures } from '../../../packages/agent-host/src/providers/sdk-shared';
import type { ProviderAdapter } from '../../../packages/agent-host/src/providers/types';
import { AgentThreadStore } from '../../../packages/agent-host/src/thread-store';
import type { AgentTools } from '../../../packages/agent-host/src/tools';
import { collectProviderEvents, providerRequest, providerTool } from './fixtures/provider-stream-fixture';

const picture = (text: string): ProviderPicture => ({ mimeType: 'image/jpeg', data: Buffer.from(text).toString('base64') });
const attached = picture('the attached photo'), shown = picture('the contact sheet');

vi.mock('electron', () => ({ clipboard: {} }));

// --- To the provider -------------------------------------------------------

const closing: (() => void)[] = [];
afterEach(() => { for (const close of closing.splice(0)) close(); });

/** Answers every request with these events, and keeps what it was sent. */
async function serve(events: unknown[], named = false) {
  const received: { url: string; body: unknown }[] = [];
  const server = http.createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; });
    request.on('end', () => {
      received.push({ url: request.url!, body: JSON.parse(text) });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of events) response.write(`${named ? `event: ${(event as { type: string }).type}\n` : ''}data: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closing.push(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

const messages: ProviderMessage[] = [
  { role: 'user', content: 'Is this one sharp?', pictures: [attached] },
  { role: 'assistant', parts: [{ type: 'tool_call', id: 'call-a', name: 'inspect', arguments: { id: 'a' }, rawArguments: '{"id":"a"}', parseError: null }] },
  { role: 'tool_results', results: [{ toolCallId: 'call-a', content: 'Found A', isError: false, pictures: [shown] }] },
];
const dataUrl = ({ data }: ProviderPicture) => `data:image/jpeg;base64,${data}`;

const ANTHROPIC = [
  { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sharp' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
];
const CHAT = [{ choices: [{ index: 0, delta: { content: 'Sharp' }, finish_reason: 'stop' }] }];
const GEMINI = [{ candidates: [{ content: { parts: [{ text: 'Sharp' }] }, finishReason: 'STOP' }] }];
const RESPONSES = [
  { type: 'response.output_text.delta', item_id: 'i', output_index: 0, content_index: 0, delta: 'Sharp', sequence_number: 1 },
  { type: 'response.completed', sequence_number: 2, response: { id: 'r', object: 'response', status: 'completed', output: [{ type: 'message', id: 'i', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Sharp', annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
];

/** Where each format carries the person's picture and the tool's. */
const at = (value: unknown, ...path: (string | number)[]) => path.reduce<unknown>(
  (inside, key) => (Array.isArray(inside) ? inside.at(Number(key)) : (inside as Record<string, unknown>)[key]), value);
const inMessages = (body: unknown) => [at(body, 'messages', 0, 'content', 0), at(body, 'messages', 2, 'content', 0, 'content', -1)];
const inChat = (body: unknown) => [at(body, 'messages', 1, 'content', -1), at(body, 'messages', -1, 'content', -1)];
const inInput = (body: unknown) => [at(body, 'input', 0, 'content', -1), at(body, 'input', -1, 'output', -1)];
const inContents = (body: unknown) => [at(body, 'contents', 0, 'parts', -1), at(body, 'contents', -1, 'parts', -1)];
const asAnthropic = ({ data }: ProviderPicture) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
const asChat = (one: ProviderPicture) => ({ type: 'image_url', image_url: { url: dataUrl(one) } });
const asResponses = (one: ProviderPicture) => ({ type: 'input_image', detail: 'auto', image_url: dataUrl(one) });
const asGemini = ({ data }: ProviderPicture) => ({ inlineData: { mimeType: 'image/jpeg', data } });

describe('pictures on the wire', () => {
  const zen = (url: string) => createProviderAdapter('opencode', { apiKey: 'test', baseUrl: `${url}/v1` });
  it.each([
    ['Anthropic', 'claude-test', ANTHROPIC, '/v1/messages', (url: string) => createProviderAdapter('anthropic', { apiKey: 'test', baseUrl: url }), inMessages, asAnthropic],
    ['OpenAI chat completions', 'gpt-test', CHAT, '/chat/completions', (url: string) => createProviderAdapter('openai-compatible', { apiKey: 'test', baseUrl: url }), inChat, asChat],
    ['OpenAI responses', 'gpt-test', RESPONSES, '/responses', (url: string) => new OpenAiResponsesAdapter({ apiKey: 'test', baseUrl: url }), inInput, asResponses],
    ['Zen as Anthropic', 'claude-test', ANTHROPIC, '/v1/messages', zen, inMessages, asAnthropic],
    ['Zen as responses', 'gpt-test', RESPONSES, '/v1/responses', zen, inInput, asResponses],
    ['Zen as Gemini', 'gemini-test', GEMINI, '/v1/models/gemini-test:streamGenerateContent?alt=sse', zen, inContents, asGemini],
    ['Zen as chat completions', 'kimi-test', CHAT, '/v1/chat/completions', zen, inChat, asChat],
  ] as const)('%s gets the attached picture and the one a tool showed', async (_name, model, events, endpoint, open, find, format) => {
    const { url, received } = await serve([...events], events === (ANTHROPIC as unknown) || events === (RESPONSES as unknown));
    const answer = await collectProviderEvents((open as (url: string) => ProviderAdapter)(url).chat(providerRequest({ model, messages, tools: [providerTool] })));
    expect(answer.at(-1)).toMatchObject({ type: 'done', assistant: [{ type: 'text', text: 'Sharp' }] });
    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe(endpoint);
    expect(find(received[0]!.body)).toEqual([format(attached), format(shown)]);
  });

  it('gives Codex the pictures of earlier messages too', () => {
    const items = JSON.stringify(toHistoryItems(messages));
    expect(items).toContain(dataUrl(attached));
    expect(items).toContain(dataUrl(shown));
  });

  it('knows a refusal in each provider’s words from another error', () => {
    for (const message of [
      '404 No endpoints found that support image input',
      '400 Invalid content type. image_url is only supported by certain models.',
      '400 this model does not support image input',
    ]) expect(refusesPictures(message), message).toBe(true);
    for (const message of ['401 Invalid key', '429 Slow down', '500 The server had an error']) expect(refusesPictures(message), message).toBe(false);
  });

  it('keeps the latest pictures when there are many, and says where one was', () => {
    const limited = limitPictures(messages, 1);
    expect(limited[0]).toEqual({ role: 'user', content: expect.stringContaining('no longer included') });
    expect(limited[2]).toEqual(messages[2]);
    expect(JSON.stringify(limitPictures(messages, 0))).not.toContain(shown.data);
  });
});

// --- In the thread ---------------------------------------------------------

let directory = '';
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pictures-')); });
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));
const filesUnder = (folder: string): string[] => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
const pictureFiles = () => filesUnder(directory).filter((file) => file.endsWith('.jpg'));

/** An assistant with one tool that shows a picture. `chat` is the provider. */
function assistant(chat: (messages: ProviderMessage[]) => 'look' | 'answer' | { error: string }, takesPictures: boolean | null = null) {
  const rules = createAgentRules(['look'], () => 'auto');
  const config = { ...createDefaultAgentConfig(), provider: 'openai' as const, model: 'test-model' };
  const threadStore = new AgentThreadStore(directory);
  const attachments = new AgentAttachmentStore('LumaFlux', { extensions: ['jpg'], readFile: async () => attached, readItem: async (id) => ({ name: `${id}.jpg`, data: attached }) });
  const sent: ProviderMessage[][] = [];
  const events: AgentThreadEvent[] = [];
  const tools: AgentTools = {
    rules, definitions: () => [{ name: 'look', description: 'Look', inputSchema: { type: 'object' } }], idOf: (name) => name, nameOf: (id) => id, decode: (_id, args) => args,
    request: async () => ({ outcome: 'succeeded', result: { photos: 3 }, pictures: [shown] }), beginBatch: () => '', endBatch: () => {}, describeContext: async () => null,
  };
  const runtime = new AgentRuntime({
    app: { name: 'LumaFlux', preamble: 'You are LumaFlux.' }, configStore: { load: () => config, setPermissions: () => config }, threadStore, attachments, tools,
    connections: { resolve: async () => ({ kind: 'key', apiKey: 'test' }), report: () => {}, takesPictures: async () => takesPictures },
    openChatSession: async () => { throw new Error('Not used with a key'); },
    createAdapter: () => ({
      id: 'openai', listModels: async (): Promise<AgentModelInfo[]> => [], validateModel: async () => 'unknown',
      async *chat(request) {
        sent.push(structuredClone(request.messages));
        const next = chat(request.messages);
        if (typeof next === 'object') yield { type: 'error', code: 'provider', message: next.error };
        else if (next === 'answer') yield { type: 'done', stopReason: 'end_turn', assistant: [{ type: 'text', text: 'Done' }] };
        else {
          const call = { id: `call-${sent.length}`, name: 'look', arguments: {}, rawArguments: '{}', parseError: null };
          yield { type: 'tool_call_end', ...call };
          yield { type: 'done', stopReason: 'tool_use', assistant: [{ type: 'tool_call', ...call }] };
        }
      },
    }),
    emit: (event) => { events.push(event); },
  });
  const thread = threadStore.create({ provider: 'openai', model: 'test-model' }).id;
  const send = async (attachmentIds?: string[]) => {
    await runtime.sendMessage({ threadId: thread, text: 'Look at this', ...(attachmentIds && { attachmentIds }) } as never);
    await vi.waitFor(() => expect(runtime.isRunning(thread)).toBe(false));
  };
  const parts = () => threadStore.get(thread)!.messages.flatMap((message: AgentMessage) => message.parts);
  return { threadStore, attachments, sent, events, thread, send, parts };
}

describe('pictures in a chat', () => {
  it('goes from the message to the model, and keeps its bytes out of the saved chat', async () => {
    let turn = 0;
    const f = assistant(() => (turn++ === 0 ? 'look' : 'answer'));
    const { attachments } = await f.attachments.attachItems(['photo-1']);
    expect(attachments[0]).toMatchObject({ name: 'photo-1.jpg', picture: dataUrl(attached) });
    await f.send(attachments.map(({ id }) => id));
    expect(f.sent[0]![0]).toMatchObject({ role: 'user', content: expect.stringContaining('photo-1.jpg (id photo-1)'), pictures: [attached] });
    expect(f.sent[1]!.at(-1)).toMatchObject({ role: 'tool_results', results: [{ pictures: [shown] }] });

    const saved = filesUnder(directory).filter((file) => file.endsWith('.json')).map((file) => fs.readFileSync(file, 'utf8')).join('');
    expect(saved).toContain('photo-1.jpg');
    expect(saved).not.toContain(attached.data);
    expect(saved).not.toContain(shown.data);
    expect(pictureFiles().map((file) => fs.readFileSync(file, 'utf8')).sort()).toEqual(['the attached photo', 'the contact sheet']);

    // Read again later, the model still sees both.
    await f.send();
    expect(JSON.stringify(f.sent.at(-1))).toContain(attached.data);
    expect(JSON.stringify(f.sent.at(-1))).toContain(shown.data);
    const [first] = f.parts().flatMap((part) => (part.type === 'picture' ? [part.picture] : []));
    expect(f.threadStore.findPicture(f.thread, first!.id)).toEqual(attached);
    expect(f.threadStore.findPicture(f.thread, '../../secret' as Id)).toBeNull();

    // A deleted chat can be put back until the next launch; then its pictures go with it.
    f.threadStore.delete(f.thread);
    f.threadStore.restore(f.thread);
    expect(f.threadStore.findPicture(f.thread, first!.id)).toEqual(attached);
    f.threadStore.delete(f.thread);
    new AgentThreadStore(directory).list();
    expect(pictureFiles()).toEqual([]);
  });

  it('refuses a picture for a model known not to take any, before anything is sent', async () => {
    const f = assistant(() => 'answer', false);
    const { attachments } = await f.attachments.attachItems(['photo-1']);
    await expect(f.send(attachments.map(({ id }) => id))).rejects.toThrow(NO_PICTURES);
    expect(f.sent).toEqual([]);
    expect(pictureFiles()).toEqual([]);
  });

  it('says so when the provider is the one to refuse, and works around a tool’s picture', async () => {
    const refuse = (messages: ProviderMessage[]) => (JSON.stringify(messages).includes('image/jpeg') ? { error: '400 this model does not support image input' } : null);
    const asked = assistant((messages) => refuse(messages) ?? 'answer');
    const { attachments } = await asked.attachments.attachItems(['photo-1']);
    await asked.send(attachments.map(({ id }) => id));
    expect(JSON.stringify(asked.threadStore.get(asked.thread))).toContain('no-pictures');

    let turn = 0;
    const worked = assistant((messages) => refuse(messages) ?? (turn++ === 0 ? 'look' : 'answer'));
    await worked.send();
    expect(worked.sent).toHaveLength(3);
    expect(JSON.stringify(worked.sent[2])).toContain('You can’t look at pictures');
    expect(worked.events.at(-1)).toMatchObject({ type: 'run_finished', reason: 'completed' });
  });

  it('takes no picture that is too large to send', async () => {
    const huge = new AgentAttachmentStore('LumaFlux', { extensions: ['jpg'], readFile: async () => ({ mimeType: 'image/jpeg', data: 'a'.repeat(5_000_001) }), readItem: async () => { throw new Error('gone'); } });
    expect(await huge.attach(['/photos/one.JPG'])).toMatchObject({ attachments: [], failed: [{ name: 'one.JPG' }] });
    expect((await huge.attachItems(['gone'])).failed).toHaveLength(1);
  });
});
