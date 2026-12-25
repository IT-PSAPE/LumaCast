import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { AgentConfigStore } from '@lumacast/agent-host';
import { redactString } from '@lumacast/desktop';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { McpService } from '../../../apps/flux/main/mcp/service';
import { createTools } from '../../../apps/flux/main/mcp/tools';
import { agentRules } from '../../../apps/flux/shared/assistant-tools';
import { Library } from '../../packages/photo-library/support';

vi.mock('electron', () => ({ clipboard: {} }));

// No drive is the system's here, so a camera's folder is on a memory card.
vi.mock('../../../packages/photo-library/src/drives', async (original) => ({ ...await original<object>(), systemDrive: async () => -1 }));

const BRIDGE = path.resolve(__dirname, '../../../apps/flux/main/mcp/stdio.ts');
const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#888' } }).jpeg().toBuffer();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close(); });

async function open(enabled = true) {
  const library = await Library.create();
  await library.shot('open/Gala/1.jpg');
  await library.shot('open/Gala/2.jpg');
  await mkdir(library.file('open/out'));
  await mkdir(library.file('elsewhere'));
  await library.run('import_photos', { paths: [library.file('open/Gala')] });
  const configStore = new AgentConfigStore(library.file('data'), agentRules);
  configStore.update({ filesystem: { allowedRoots: [library.file('open')] }, mcp: { enabled } });
  const { service } = library.commands;
  const mcp = new McpService({
    dataDir: library.file('data'), token: 'secret-token', configStore, bridge: BRIDGE,
    createTools: () => createTools({ commands: library.commands, thumbnails: { get: async () => picture } }, () => configStore.load().filesystem.allowedRoots),
    library: () => ({ shoots: service.state().shoots, photos: service.allPhotos() }),
  });
  closing.push(() => mcp.close());
  await mcp.start();
  return { library, configStore, mcp, shoot: library.state.shoots[0]!.id };
}

/** An outside app, started the way Settings says. `answer` makes it one that can put questions. */
async function connect(mcp: McpService, answer?: (message: string) => ElicitResult) {
  const client = new Client({ name: 'claude-code', title: 'Claude Code', version: '1' }, { capabilities: answer ? { elicitation: {} } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, ({ params }) => answer(params.message));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BRIDGE, mcp.connectionFile], stderr: 'ignore' }));
  closing.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const { isError, content } = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
    return { isError: isError === true, content, text: content.find(({ type }) => type === 'text')?.text ?? '' };
  };
  return { client, call };
}
const allow = (answer: string) => (): ElicitResult => ({ action: 'accept', content: { answer } });

it('gives an outside app the tools and pictures, and knows it by its own name', async () => {
  const { mcp, shoot } = await open();
  const { client, call } = await connect(mcp);
  expect((await client.listTools()).tools).toHaveLength(16);
  expect(client.getInstructions()).toContain('LumaFlux');
  expect(client.getInstructions()).toContain('These tools show you pictures: contact_sheet, check_photo, check_export.');
  const { content } = await call('contact_sheet', { shoot });
  expect(content.map(({ type }) => type)).toEqual(['image', 'text']);
  expect((await sharp(Buffer.from(content[0]!.data!, 'base64')).metadata()).format).toBe('jpeg');
  expect((await call('get_editing_guide')).text).toContain('# ');
  expect(mcp.status()).toMatchObject({ enabled: true, running: true, apps: [{ name: 'Claude Code', connected: true }] });
});

it('keeps the token in a file only its owner can read, and takes it away with the switch', async () => {
  const { mcp } = await open();
  const { url, token } = JSON.parse(await readFile(mcp.connectionFile, 'utf8'));
  expect(token).toBe('secret-token');
  if (process.platform !== 'win32') expect((await stat(mcp.connectionFile)).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(mcp.status()) + mcp.connectInstruction('claude-code')).not.toContain('secret-token');
  expect((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
  expect(await mcp.setEnabled(false)).toMatchObject({ enabled: false, running: false });
  await expect(stat(mcp.connectionFile)).rejects.toThrow('ENOENT');
  await expect(fetch(url)).rejects.toThrow();
});

it('says what to allow in Settings to an app that cannot ask, instead of leaving it stuck', async () => {
  const { library, configStore, mcp, shoot } = await open();
  const { call } = await connect(mcp);
  const args = { shoot, directory: library.file('open/out') };
  const refused = await call('export', args);
  expect(refused).toMatchObject({ isError: true });
  expect(refused.text).toMatch(/can’t ask them for it\. They can allow it in LumaFlux under Settings › Assistant › Permissions › Apps on this (Mac|computer)\./);
  expect(library.state.jobs).toEqual([]);
  configStore.setPermissions('apps', { export: 'auto' });
  expect((await call('export', args)).text).toContain('"status":"completed"');
});

it('asks in the app itself, and remembers Always', async () => {
  const { library, configStore, mcp, shoot } = await open();
  const asked: string[] = [];
  let reply = allow('Block');
  const { call } = await connect(mcp, (message) => { asked.push(message); return reply(); });
  const args = { shoot, directory: library.file('open/out') };
  expect((await call('export', args)).text).toContain('didn’t allow this');
  expect(asked[0]).toBe(`LumaFlux: Export 2 photos to out? (${library.file('open/out')})`);
  reply = () => ({ action: 'cancel' });
  expect((await call('export', args)).isError).toBe(true);
  expect(library.state.jobs).toEqual([]);
  reply = allow('Allow once');
  expect((await call('export', args)).isError).toBe(false);
  reply = allow('Always allow');
  expect((await call('export', args)).isError).toBe(false);
  expect(asked).toHaveLength(4);
  expect((await call('export', args)).isError).toBe(false);
  expect(asked).toHaveLength(4);
  expect(agentRules.permissionFor(configStore.load().permissions, 'chat', 'export')).toBe('ask');
});

it('tells an app’s person that photos of a memory card are copied, and where', async () => {
  const { library, mcp } = await open();
  await library.shot('open/DCIM/1.jpg');
  const asked: string[] = [];
  const { call } = await connect(mcp, (message) => { asked.push(message); return allow('Block')(); });
  for (const folder of ['open/DCIM', 'open/Gala']) await call('import', { paths: [library.file(folder)] });
  expect(asked).toEqual([
    `LumaFlux: Copy and import DCIM? Copies go to ${library.commands.copyFolder.get()}. (${library.file('open/DCIM')})`,
    `LumaFlux: Import from Gala? (${library.file('open/Gala')})`,
  ]);
});

it('does not ask about what would fail anyway, and never runs what is blocked', async () => {
  const { library, configStore, mcp, shoot } = await open();
  const asked: string[] = [];
  const { call } = await connect(mcp, (message) => { asked.push(message); return allow('Allow once')(); });
  expect((await call('export', { shoot, directory: library.file('elsewhere') })).text).toContain('PATH_DENIED');
  expect(asked).toEqual([]);
  configStore.setPermissions('apps', { set_flags: 'deny' });
  expect((await call('set_flags', { pick: [library.state.photos[0]!.id] })).text).toContain('blocked this for other apps');
  expect(library.state.photos[0]!.flag).toBeNull();
});

it('lets a chat’s own provider app in while other apps are not, by the chat’s rules', async () => {
  const { mcp } = await open(false);
  expect(mcp.status().running).toBe(false);
  const calls: unknown[] = [];
  const session = await mcp.openChatSession(async (name, args) => { calls.push([name, args]); return { ok: true, content: [{ type: 'text', text: 'done' }] }; });
  const client = new Client({ name: 'codex', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(session.endpoint), { requestInit: { headers: { Authorization: `Bearer ${session.token}` } } }));
  closing.push(() => client.close());
  const names = (await client.listTools()).tools.map(({ name }) => name);
  expect(names).toContain('edit_photos');
  expect(names).not.toContain('get_editing_guide');
  await client.callTool({ name: 'undo', arguments: { redo: true } });
  expect(calls).toEqual([['undo', { redo: true }]]);
  // Its use is not an outside app's, and nothing is left for one to connect with.
  expect(mcp.status()).toMatchObject({ running: false, apps: [] });
  await expect(stat(mcp.connectionFile)).rejects.toThrow('ENOENT');
  session.close();
  await vi.waitFor(() => expect(fetch(session.endpoint)).rejects.toThrow());
});

it('keeps a place for the chat however many sessions outside apps hold', async () => {
  const { mcp } = await open();
  const { url } = JSON.parse(await readFile(mcp.connectionFile, 'utf8'));
  const start = (token: string) => fetch(url, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'one', version: '1' } } }),
  }).then(async (response) => { await response.text(); return response.status; });
  for (let n = 0; n < 16; n++) expect(await start('secret-token')).toBe(200);
  expect(await start('secret-token')).toBe(429);
  const chat = await mcp.openChatSession(async () => ({ ok: false, error: 'not used' }));
  expect(await start(chat.token)).toBe(200);
});

it('keeps what outside apps connect with out of the logs', async () => {
  const { mcp } = await open();
  expect(redactString('sent secret-token')).not.toContain('secret-token');
  await mcp.close();
  expect(redactString('sent secret-token')).toContain('secret-token');
});
