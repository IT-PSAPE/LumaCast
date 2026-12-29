import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppCommandFinder } from '../../../packages/agent-host/src/provider-apps/app-command';
import { CodexApp, errorCodeFor, toHistoryItems } from '../../../packages/agent-host/src/provider-apps/codex-app';
import type { ProviderAppChatRequest } from '../../../packages/agent-host/src/provider-apps';
import type { ProviderStreamEvent } from '../../../packages/agent-host/src/providers';

const windows = process.platform === 'win32';
const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-codex.mjs');
type Logged = Record<string, unknown> & { method?: string; params?: Record<string, unknown> };

let directory: string;
const apps: CodexApp[] = [];
beforeEach(() => { directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cast-codex-'))); });
afterEach(() => {
  for (const app of apps.splice(0)) app.dispose();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  // On Windows, taskkill is still ending the launcher and holds its file for a moment.
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

function setup(plan: Record<string, unknown> = {}, { signedIn = true, signInTimeoutMs = 5_000 } = {}) {
  const command = path.join(directory, windows ? 'codex.cmd' : 'codex');
  const launcher = windows
    ? `@echo off\r\n"${process.execPath}" "${FAKE}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`;
  fs.writeFileSync(command, launcher, { mode: 0o755 });
  const setPlan = (next: Record<string, unknown>) => fs.writeFileSync(path.join(directory, 'plan.json'), JSON.stringify(next));
  setPlan(plan);
  if (signedIn) fs.writeFileSync(path.join(directory, 'signed-in'), '');
  const find = vi.fn(async (): Promise<{ file: string; env: NodeJS.ProcessEnv } | null> => ({ file: command, env: { ...process.env, FAKE_CODEX: directory } }));
  const app = new CodexApp({ appName: 'LumaCast', finder: { find }, signInTimeoutMs });
  apps.push(app);
  const log = (): Logged[] => {
    const file = path.join(directory, 'log');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Logged) : [];
  };
  const pids = () => log().flatMap((entry) => [entry.pid, entry.child]).filter((pid): pid is number => typeof pid === 'number');
  const allGone = () => vi.waitFor(() => { for (const pid of pids()) expect(isRunning(pid)).toBe(false); }, { timeout: 5_000 });
  return { app, find, setPlan, log, pids, allGone, sent: (method: string) => log().find((entry) => entry.method === method)?.params };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function request(patch: Partial<ProviderAppChatRequest> = {}): ProviderAppChatRequest {
  return {
    model: 'other', system: 'You are LumaCast.', messages: [{ role: 'user', content: 'Hi "there"' }],
    mcp: { endpoint: 'http://127.0.0.1:1/mcp', token: 'secret-session-token' }, signal: new AbortController().signal, ...patch,
  };
}

async function collect(app: CodexApp, input = request()): Promise<ProviderStreamEvent[]> {
  const events: ProviderStreamEvent[] = [];
  for await (const event of app.chat(input)) events.push(event);
  return events;
}

const completed = { method: 'turn/completed', params: { turn: { status: 'completed' } } };
const failed = (error: unknown) => ({ method: 'turn/completed', params: { turn: { status: 'failed', error } } });

describe('Codex sign-in', () => {
  it('tells installed, signed-in and missing apart, and asks again only when told to', async () => {
    const { app, find, log } = setup({}, { signedIn: false });
    expect(await app.status()).toEqual({ name: 'Codex', signedIn: false });
    fs.writeFileSync(path.join(directory, 'signed-in'), '');
    expect(await app.status()).toEqual({ name: 'Codex', signedIn: false });
    expect(log()).toHaveLength(1);
    const [first, second] = await Promise.all([app.status(true), app.status(true)]);
    expect([first, second]).toEqual([{ name: 'Codex', signedIn: true }, { name: 'Codex', signedIn: true }]);
    expect(log()).toHaveLength(2);
    find.mockResolvedValue(null);
    expect(await app.status(true)).toBeNull();
    await expect(app.signIn()).rejects.toThrow('isn’t installed');
  });

  it('resolves when the person has signed in', async () => {
    const { app } = setup({ login: 'ok' }, { signedIn: false });
    await app.signIn();
    expect(await app.status()).toEqual({ name: 'Codex', signedIn: true });
  });

  it('gives up after a while and ends the process', async () => {
    const { app, allGone } = setup({ login: 'hang' }, { signedIn: false, signInTimeoutMs: 400 });
    await app.signIn();
    await allGone();
    expect(await app.status()).toEqual({ name: 'Codex', signedIn: false });
  });

  it('keeps one sign-in at a time, and ends it when LumaCast quits', async () => {
    const { app, pids, allGone } = setup({ login: 'hang' }, { signedIn: false });
    const first = app.signIn();
    await vi.waitFor(() => expect(pids()).toHaveLength(1), { timeout: 3_000 });
    const second = app.signIn();
    await first;
    await vi.waitFor(() => expect(pids()).toHaveLength(2), { timeout: 3_000 });
    app.dispose();
    await second;
    await allGone();
    await expect(app.signIn()).rejects.toThrow('closing');
  });
});

describe('Codex models', () => {
  it('lists what the plan offers, its default first', async () => {
    const { app, log, allGone } = setup();
    expect((await app.listModels()).map(({ id, label }) => [id, label])).toEqual([['main', 'Main'], ['other', 'Other']]);
    await app.listModels();
    expect(log().filter((entry) => entry.method === 'model/list')).toHaveLength(1);
    await allGone();
  });

  it('says to update a Codex that cannot start', async () => {
    const { app } = setup({ start: 'crash' });
    await expect(app.listModels()).rejects.toThrow('Update Codex');
    expect(await collect(app)).toEqual([{ type: 'error', code: 'provider', message: expect.stringContaining('Update Codex') }]);
  });
});

describe('a Codex reply', () => {
  it('starts locked down in an empty folder, with only LumaCast’s tools', async () => {
    const { app, log, sent, allGone } = setup({ turn: [completed] });
    await collect(app);
    const [{ args, cwd, files, token }] = log() as [{ args: string[]; cwd: string; files: string[]; token: string }];
    for (const setting of ['features.shell_tool=false', 'features.unified_exec=false', 'features.hooks=false', 'features.plugins=false', 'features.apps=false', 'web_search=disabled', 'project_doc_max_bytes=0', 'notify=[]']) {
      expect(args).toContain(setting);
    }
    expect(files).toEqual([]);
    // The token travels where other programs on this computer can't list it.
    expect(token).toBe('secret-session-token');
    expect(JSON.stringify(args)).not.toContain('secret-session-token');
    const start = sent('thread/start');
    expect(JSON.stringify(start)).not.toContain('secret-session-token');
    expect(start).toMatchObject({
      model: 'other', ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only', environments: [], baseInstructions: 'You are LumaCast.',
      config: { mcp_servers: { 'my-files': { enabled: false }, lumacast_chat: { url: 'http://127.0.0.1:1/mcp', bearer_token_env_var: 'LUMACAST_CHAT_TOKEN' } } },
    });
    expect(sent('turn/start')).toMatchObject({ input: [{ type: 'text', text: 'Hi "there"' }], effort: 'low' });
    expect(sent('thread/inject_items')).toBeUndefined();
    await allGone();
    await vi.waitFor(() => expect(fs.existsSync(cwd)).toBe(false));
  });

  it('streams text and token counts, and repeats nothing', async () => {
    const { app } = setup({ turn: [
      { method: 'item/started', params: { item: { type: 'agentMessage', id: 'a' } } },
      { method: 'item/agentMessage/delta', params: { itemId: 'a', delta: 'Hel' } },
      { method: 'item/agentMessage/delta', params: { itemId: 'a', delta: 'lo' } },
      { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'a', text: 'Hello' } } },
      { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'b', text: 'Bye' } } },
      { method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 7, outputTokens: 3 } } } },
      completed,
    ] });
    expect(await collect(app)).toEqual([
      { type: 'text_delta', text: 'Hel' }, { type: 'text_delta', text: 'lo' }, { type: 'text_delta', text: '\n\n' }, { type: 'text_delta', text: 'Bye' },
      { type: 'usage', inputTokens: 7, outputTokens: 3 }, { type: 'done', stopReason: 'end_turn', assistant: [] },
    ]);
  });

  it.each(['commandExecution', 'fileChange', 'webSearch', 'someFutureTool'])('is ended if Codex starts a %s', async (type) => {
    const { app, allGone } = setup({ turn: [{ method: 'item/started', params: { item: { type, id: 'x' } } }] });
    expect(await collect(app)).toEqual([{ type: 'error', code: 'provider', message: expect.stringContaining('outside LumaCast') }]);
    await allGone();
  });

  it('allows only LumaCast’s own server, and refuses every approval', async () => {
    const { app, log } = setup({ turn: [
      { id: 91, method: 'item/commandExecution/requestApproval', params: {} },
      { id: 92, method: 'something/new', params: {} },
    ], afterAnswer: { 92: [
      { method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'x', server: 'lumacast_chat' } } },
      { method: 'item/agentMessage/delta', params: { itemId: 'a', delta: 'Done' } },
      { method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'y', server: 'my-files' } } },
    ] } });
    expect(await collect(app)).toEqual([{ type: 'text_delta', text: 'Done' }, { type: 'error', code: 'provider', message: expect.stringContaining('outside LumaCast') }]);
    expect(log().filter((entry) => 'answer' in entry)).toEqual([{ answer: { decision: 'decline' }, refused: false }, { answer: null, refused: true }]);
  });

  it('explains a failure, a refused request and a crash', async () => {
    const { app, setPlan } = setup({ turn: [failed({ message: 'Sign in again', codexErrorInfo: 'unauthorized' })] });
    expect(await collect(app)).toEqual([{ type: 'error', code: 'auth', message: 'Sign in again' }]);
    setPlan({ refuse: { 'turn/start': 'The model gone is not supported' } });
    expect(await collect(app)).toEqual([{ type: 'error', code: 'invalid_model', message: 'The model gone is not supported' }]);
    setPlan({ exitDuringTurn: true });
    expect(await collect(app)).toEqual([{ type: 'error', code: 'provider', message: 'Codex stopped unexpectedly. Try again.' }]);
  });

  it('leaves nothing running when stopped, even a Codex that ignores it', async () => {
    const { app, sent, pids, allGone } = setup({ child: true, stubborn: true });
    const controller = new AbortController();
    const reply = collect(app, request({ signal: controller.signal }));
    await vi.waitFor(() => expect(sent('turn/start')).toBeDefined(), { timeout: 5_000 });
    controller.abort();
    expect(await reply).toEqual([]);
    expect(pids()).toHaveLength(2);
    await allGone();
  });

  it('is ended at once when LumaCast quits', async () => {
    const { app, sent, log, allGone } = setup({ child: true, stubborn: true });
    const reply = collect(app);
    await vi.waitFor(() => expect(sent('turn/start')).toBeDefined(), { timeout: 5_000 });
    app.dispose();
    const cwd = log()[0]!.cwd as string;
    await reply;
    await allGone();
    await vi.waitFor(() => expect(fs.existsSync(cwd)).toBe(false), { timeout: 3_000 });
    expect(await collect(app)).toEqual([{ type: 'error', code: 'provider', message: 'LumaCast is closing.' }]);
  });

  it('never starts for a reply that was already stopped', async () => {
    const { app, log } = setup();
    expect(await collect(app, request({ signal: AbortSignal.abort() }))).toEqual([]);
    expect(log()).toEqual([]);
  });
});

describe('what Codex is told and tells', () => {
  it('replays a conversation held with another provider, with call ids of its own', async () => {
    const call = (id: string) => ({ type: 'tool_call' as const, id, name: 'playlist_list', arguments: {}, rawArguments: '{}', parseError: null });
    const messages: ProviderAppChatRequest['messages'] = [
      { role: 'user', content: 'List them' },
      { role: 'assistant', parts: [call('0')] },
      { role: 'tool_results', results: [{ toolCallId: '0', content: '[]', isError: false }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'None.' }, call('0')] },
      { role: 'tool_results', results: [{ toolCallId: '0', content: '[1]', isError: false }] },
      { role: 'user', content: 'Thanks' },
    ];
    const items = toHistoryItems(messages.slice(0, -1));
    expect(items.map((item) => ('call_id' in item ? item.call_id : item.role))).toEqual(['user', 'call_1', 'call_1', 'assistant', 'call_2', 'call_2']);
    const { app, sent } = setup({ turn: [completed] });
    await collect(app, request({ messages }));
    expect(sent('thread/inject_items')).toEqual({ threadId: 't1', items });
    expect(sent('turn/start')).toMatchObject({ input: [{ text: 'Thanks' }] });
  });

  it.each([
    ['unauthorized', 'auth'], ['usageLimitExceeded', 'rate_limit'], ['modelNotFound', 'invalid_model'],
    [{ httpConnectionFailed: { httpStatusCode: null } }, 'network'], [{ httpConnectionFailed: { httpStatusCode: 401 } }, 'auth'],
    [{ responseTooManyFailedAttempts: { httpStatusCode: 429 } }, 'rate_limit'], [{ httpConnectionFailed: { httpStatusCode: 503 } }, 'provider'], ['other', 'provider'],
  ] as const)('names the cause of %j as %s', (codexErrorInfo, code) => {
    expect(errorCodeFor({ message: 'Failed', codexErrorInfo } as never)).toBe(code);
  });
});

describe('finding a command', () => {
  const options = { shellVariables: ['CODEX_HOME'], withheldVariables: ['OPENAI_API_KEY'] };
  const command = (dir: string) => {
    fs.mkdirSync(path.join(directory, dir), { recursive: true });
    const file = path.join(directory, dir, windows ? 'fake-tool.cmd' : 'fake-tool');
    fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
    return file;
  };
  const shell = (body: string) => {
    const file = path.join(directory, 'shell');
    fs.writeFileSync(file, `#!/bin/sh\necho x >> "${directory}/asked"\n${body}\n`, { mode: 0o755 });
    return file;
  };

  it.runIf(windows)('finds npm commands in AppData without asking a login shell', async () => {
    vi.stubEnv('PATH', '');
    vi.stubEnv('APPDATA', directory);
    vi.stubEnv('OPENAI_API_KEY', 'must-not-be-billed');
    const file = command('npm');
    const found = await new AppCommandFinder('fake-tool', { ...options, home: directory, shell: shell('exit 1') }).find();
    expect(found?.file).toBe(file);
    expect(found?.env.PATH?.split(path.delimiter)[0]).toBe(path.dirname(file));
    expect(found?.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(fs.existsSync(path.join(directory, 'asked'))).toBe(false);
  });

  it.skipIf(windows)('looks where the login shell does when LumaCast has a bare PATH, asking it once', async () => {
    const file = command('from-shell');
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('OPENAI_API_KEY', 'must-not-be-billed');
    const finder = new AppCommandFinder('fake-tool', { ...options, home: directory, shell: shell(`echo "Welcome"; PATH="${path.dirname(file)}:$PATH" CODEX_HOME=/custom /bin/sh -c "$2"`) });
    const found = await finder.find();
    expect(found?.file).toBe(file);
    expect(found?.env).toMatchObject({ CODEX_HOME: '/custom', PATH: expect.stringMatching(new RegExp(`^${path.dirname(file)}:`)) });
    expect(found?.env).not.toHaveProperty('OPENAI_API_KEY');
    await finder.find();
    expect(fs.readFileSync(path.join(directory, 'asked'), 'utf8')).toBe('x\n');
  });

  it('falls back to the usual folders, and never runs one from a relative PATH entry', async () => {
    // A Windows temp directory can be on another drive, making path.relative absolute.
    const relative = path.relative(process.cwd(), directory);
    vi.stubEnv('PATH', ['.', path.isAbsolute(relative) ? 'relative-bin' : relative].join(path.delimiter));
    command('.');
    const finder = new AppCommandFinder('fake-tool', { ...options, home: directory, shell: shell('exit 1') });
    expect(await finder.find()).toBeNull();
    const file = command('.bun/bin');
    expect((await finder.find())?.file).toBe(file);
  });

  it('does not ask the shell when the command is on its own PATH', async () => {
    const file = command('bin');
    vi.stubEnv('PATH', path.dirname(file));
    expect((await new AppCommandFinder('fake-tool', { ...options, home: directory, shell: shell('exit 1') }).find())?.file).toBe(file);
    expect(fs.existsSync(path.join(directory, 'asked'))).toBe(false);
  });
});
