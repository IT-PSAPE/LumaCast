import { mkdtemp, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { AgentModelInfo, AgentProviderApp } from '@lumacast/agent-model';
import type { ProviderErrorCode, ProviderMessage, ProviderPicture, ProviderStreamEvent } from '../providers';
import { pictureUrl } from '../providers/sdk-shared';
import { ProviderError } from '../providers/types';
import { AppCommandFinder, endProcess, exited, startCommand, type AppCommand } from './app-command';
import { isAllowedItem, LOCKED_ARGS, MCP_SERVER_NAME, MCP_TOKEN_VARIABLE, mcpServers } from './codex-lockdown';
import type { CodexConfig, CodexContent, CodexHistoryItem, CodexModel, CodexModelPage, CodexThreadStarted, CodexTurnError } from './codex-protocol';
import { JsonRpcProcess, RpcProcessExit, type RpcNotification } from './json-rpc-process';
import type { ProviderApp, ProviderAppChatRequest } from './types';

const NAME = 'Codex';
const STATUS_FRESH_MS = 30_000;
const STATUS_TIMEOUT_MS = 10_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const START_TIMEOUT_MS = 30_000;
/** Codex tries a lost connection again for about half a minute, which is a long time to look at an empty reply. */
const RECONNECT_PATIENCE_MS = 10_000;

const UPDATE_CODEX = 'Codex couldn’t start. Update Codex and try again.';
const STOPPED = 'Codex stopped unexpectedly. Try again.';

function defaultFinder(): Pick<AppCommandFinder, 'find'> {
  return new AppCommandFinder('codex', {
    shellVariables: ['CODEX_HOME'],
    // The person chose their Codex plan, so a key in the environment must not be billed instead.
    withheldVariables: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'],
    extraDirs: process.platform === 'darwin' ? ['/Applications/Codex.app/Contents/Resources'] : [],
  });
}

/** Which failure this is to the person, from Codex's own error codes. */
export function errorCodeFor(error: CodexTurnError | null | undefined): ProviderErrorCode {
  const info = error?.codexErrorInfo;
  const kind = typeof info === 'string' ? info : Object.keys(info ?? {})[0] ?? '';
  const httpStatus = typeof info === 'object' && info ? info[kind]?.httpStatusCode ?? null : null;
  if (kind === 'unauthorized' || httpStatus === 401) return 'auth';
  if (/(usage|rate|spend)LimitExceeded$|^sessionBudgetExceeded$/i.test(kind) || httpStatus === 429) return 'rate_limit';
  if (kind === 'modelNotFound' || httpStatus === 404 || /model\b.{0,80}\b(does not exist|not supported|not found)/i.test(error?.message ?? '')) return 'invalid_model';
  // With a status, the server was reached and answered with an error.
  if (/^(httpConnectionFailed|responseStreamConnectionFailed|responseStreamDisconnected|responseTooManyFailedAttempts)$/.test(kind) && httpStatus === null) return 'network';
  return 'provider';
}

function withPictures(text: string, pictures: readonly ProviderPicture[]): CodexContent[] {
  return [...(text ? [{ type: 'input_text' as const, text }] : []), ...pictures.map((picture) => ({ type: 'input_image' as const, image_url: pictureUrl(picture) }))];
}

/**
 * The conversation so far as Codex would have recorded it. Call ids are
 * numbered afresh: another provider's can repeat from one turn to the next.
 */
export function toHistoryItems(messages: readonly ProviderMessage[]): CodexHistoryItem[] {
  const items: CodexHistoryItem[] = [];
  let calls = 0;
  let ids = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'user') {
      items.push({ type: 'message', role: 'user', content: withPictures(message.content, message.pictures ?? []) });
    } else if (message.role === 'assistant') {
      ids = new Map();
      for (const part of message.parts) {
        if (part.type === 'text') {
          items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: part.text }] });
          continue;
        }
        const callId = `call_${(calls += 1)}`;
        ids.set(part.id, callId);
        items.push({ type: 'function_call', call_id: callId, name: part.name, namespace: `mcp__${MCP_SERVER_NAME}`, arguments: part.rawArguments });
      }
    } else {
      for (const result of message.results) {
        const callId = ids.get(result.toolCallId);
        if (callId) items.push({ type: 'function_call_output', call_id: callId, output: result.pictures?.length ? withPictures(result.content, result.pictures) : result.content });
      }
    }
  }
  return items;
}

/** Nothing Codex asks for is ever allowed: this app's own rules are the only ones that count. */
function answerRequest(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' };
    case 'item/tool/requestUserInput':
      return { answers: {} };
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null };
    default:
      return undefined;
  }
}

function toModelInfo(model: CodexModel): AgentModelInfo {
  return {
    id: model.model, label: model.displayName, contextWindow: null, maxOutputTokens: null, supportsTools: true, isFree: false, vendor: 'openai',
    ...(model.inputModalities ? { supportsPictures: model.inputModalities.includes('image') } : {}),
  };
}

interface CodexSession {
  rpc: JsonRpcProcess;
  cwd: string;
  close: () => void;
}

export interface CodexAppOptions {
  /** The app that drives Codex, by the name people know. */
  appName: string;
  finder?: Pick<AppCommandFinder, 'find'>;
  signInTimeoutMs?: number;
}

/** Chats on a person's ChatGPT plan, by driving the Codex they have installed. */
export class CodexApp implements ProviderApp {
  readonly provider = 'openai' as const;

  private readonly appName: string;
  private readonly finder: Pick<AppCommandFinder, 'find'>;
  private readonly signInTimeoutMs: number;
  private cached: { at: number; status: AgentProviderApp | null } | null = null;
  private checking: Promise<AgentProviderApp | null> | null = null;
  private signingIn: ChildProcess | null = null;
  private models: CodexModel[] | null = null;
  private readonly sessions = new Set<CodexSession>();
  private disposed = false;

  constructor(options: CodexAppOptions) {
    this.appName = options.appName;
    this.finder = options.finder ?? defaultFinder();
    this.signInTimeoutMs = options.signInTimeoutMs ?? SIGN_IN_TIMEOUT_MS;
  }

  status(refresh = false): Promise<AgentProviderApp | null> {
    if (!refresh && this.cached && Date.now() - this.cached.at < STATUS_FRESH_MS) return Promise.resolve(this.cached.status);
    this.checking ??= this.check()
      .catch(() => null)
      .then((status) => {
        this.cached = { at: Date.now(), status };
        return status;
      })
      .finally(() => { this.checking = null; });
    return this.checking;
  }

  async signIn(): Promise<void> {
    const command = await this.requireCommand();
    // Asking again means the earlier browser tab was lost, and only one sign-in can listen for its answer.
    if (this.signingIn) endProcess(this.signingIn);
    const child = startCommand(command, ['login'], { stdio: 'ignore' });
    this.signingIn = child;
    try {
      await exited(child, this.signInTimeoutMs);
    } finally {
      if (this.signingIn === child) this.signingIn = null;
      // The plan decides which models there are.
      this.models = null;
      this.cached = null;
    }
  }

  async listModels(refresh = false): Promise<AgentModelInfo[]> {
    if (refresh || !this.models) {
      let session: CodexSession | null = null;
      try {
        session = await this.open(() => {}, () => {});
        this.models = await this.loadModels(session.rpc);
      } catch (error) {
        throw new ProviderError('provider', error instanceof RpcProcessExit ? UPDATE_CODEX : error instanceof Error ? error.message : String(error));
      } finally {
        session?.close();
      }
    }
    return this.models.map(toModelInfo);
  }

  async *chat({ model, system, messages, mcp, signal }: ProviderAppChatRequest): AsyncIterable<ProviderStreamEvent> {
    if (signal.aborted) return;
    const events: ProviderStreamEvent[] = [];
    let wake = (): void => {};
    const push = (...next: ProviderStreamEvent[]): void => {
      events.push(...next);
      wake();
    };
    const question = messages.at(-1);
    if (question?.role !== 'user') throw new Error('There is no message to answer.');

    let session: CodexSession | null = null;
    const stop = (): void => {
      session?.close();
      wake();
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      const listener = turnListener(this.appName, push, () => session?.close());
      session = await this.open(listener, () => push({ type: 'error', code: 'provider', message: STOPPED }), { [MCP_TOKEN_VARIABLE]: mcp.token });
      if (signal.aborted) return;
      const { rpc, cwd } = session;
      this.models ??= await this.loadModels(rpc);
      const { config } = await rpc.request<CodexConfig>('config/read', { includeLayers: false });
      const { thread } = await rpc.request<CodexThreadStarted>('thread/start', {
        model,
        modelProvider: 'openai',
        cwd,
        // Nothing is written to the person's own list of Codex sessions.
        ephemeral: true,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        environments: [],
        baseInstructions: system,
        developerInstructions: '',
        config: { mcp_servers: mcpServers(Object.keys(config.mcp_servers ?? {}), mcp.endpoint) },
      });
      const history = toHistoryItems(messages.slice(0, -1));
      if (history.length > 0) await rpc.request('thread/inject_items', { threadId: thread.id, items: history });
      await rpc.request('turn/start', {
        threadId: thread.id,
        input: [
          { type: 'text', text: question.content, text_elements: [] },
          ...(question.pictures ?? []).map((picture) => ({ type: 'image', url: pictureUrl(picture) })),
        ],
        // The person's own setting is for their code, and may not suit this model.
        effort: this.models.find((entry) => entry.model === model)?.defaultReasoningEffort ?? null,
      });

      while (!signal.aborted) {
        const event = events.shift();
        if (!event) {
          await new Promise<void>((resolve) => { wake = resolve; });
          continue;
        }
        yield event;
        if (event.type === 'done' || event.type === 'error') return;
      }
    } catch (error) {
      if (signal.aborted) return;
      // What Codex said before it failed explains more than the failure does.
      const said = events.find((event) => event.type === 'error' && event.message !== STOPPED);
      if (said) yield said;
      else if (error instanceof RpcProcessExit) yield { type: 'error', code: 'provider', message: UPDATE_CODEX };
      else {
        const message = error instanceof Error ? error.message : String(error);
        yield { type: 'error', code: errorCodeFor({ message }), message };
      }
    } finally {
      signal.removeEventListener('abort', stop);
      session?.close();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.signingIn) endProcess(this.signingIn, true);
    for (const session of this.sessions) {
      session.rpc.close(true);
      // Windows locks the working directory until taskkill finishes. The exit handler removes it then.
      if (process.platform !== 'win32') rmSync(session.cwd, { recursive: true, force: true });
    }
  }

  // --- The command ---------------------------------------------------------

  private async check(): Promise<AgentProviderApp | null> {
    const command = await this.finder.find();
    if (!command) return null;
    const { code } = await exited(startCommand(command, ['login', 'status'], { stdio: 'ignore' }), STATUS_TIMEOUT_MS);
    return { name: NAME, signedIn: code === 0 };
  }

  private async requireCommand(): Promise<AppCommand> {
    const command = await this.finder.find();
    if (!command) throw new Error('Codex isn’t installed on this computer.');
    if (this.disposed) throw new Error(`${this.appName} is closing.`);
    return command;
  }

  /** Starts Codex locked down, in an empty folder of its own that goes when it does. */
  private async open(
    onNotification: (notification: RpcNotification) => void,
    onExit: () => void,
    env: NodeJS.ProcessEnv = {},
  ): Promise<CodexSession> {
    const command = await this.requireCommand();
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'lumacast-codex-'));
    if (this.disposed) {
      await rm(cwd, { recursive: true, force: true });
      throw new Error(`${this.appName} is closing.`);
    }
    const child = startCommand(command, LOCKED_ARGS, { cwd, env, stdio: 'pipe' });
    const rpc = new JsonRpcProcess(child, {
      onNotification,
      onRequest: answerRequest,
      onExit: () => {
        this.sessions.delete(session);
        void rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        onExit();
      },
    });
    const session: CodexSession = { rpc, cwd, close: () => rpc.close() };
    this.sessions.add(session);

    const timer = setTimeout(session.close, START_TIMEOUT_MS);
    try {
      await rpc.request('initialize', {
        clientInfo: { name: this.appName.toLowerCase(), title: this.appName, version: '1' },
        // `environments` and adding earlier messages are both marked experimental.
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
    } catch (error) {
      session.close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    rpc.notify('initialized');
    return session;
  }

  private async loadModels(rpc: JsonRpcProcess): Promise<CodexModel[]> {
    const models: CodexModel[] = [];
    let cursor: string | null = null;
    do {
      const page: CodexModelPage = await rpc.request<CodexModelPage>('model/list', { cursor });
      models.push(...page.data.filter((model) => !model.hidden));
      cursor = page.nextCursor ?? null;
    } while (cursor !== null);
    return models.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }
}

/** Turns what Codex reports about a turn into the events of a reply. */
function turnListener(appName: string, push: (...events: ProviderStreamEvent[]) => void, stop: () => void): (notification: RpcNotification) => void {
  /** Messages that have streamed, so one that arrives whole is not repeated. */
  const streamed = new Set<string>();
  let spoke = false;
  let lastItem = '';
  let reconnectingSince: number | null = null;
  const text = (itemId: string, delta: string): void => {
    if (delta.length === 0) return;
    // Two messages in a row would otherwise run together.
    if (spoke && lastItem !== itemId) push({ type: 'text_delta', text: '\n\n' });
    spoke = true;
    lastItem = itemId;
    push({ type: 'text_delta', text: delta });
  };

  return ({ method, params }) => {
    const item = (params.item ?? {}) as { type?: unknown; id?: string; text?: string; server?: unknown };
    if (method.startsWith('item/')) reconnectingSince = null;
    switch (method) {
      case 'error': {
        // The final failure arrives with the turn; this is for the ones on the way there.
        const { error, willRetry } = params as { error?: CodexTurnError; willRetry?: boolean };
        if (!willRetry || errorCodeFor(error) !== 'network') return;
        reconnectingSince ??= Date.now();
        if (Date.now() - reconnectingSince < RECONNECT_PATIENCE_MS) return;
        stop();
        push({ type: 'error', code: 'network', message: 'Codex couldn’t reach OpenAI.' });
        return;
      }
      case 'item/started':
        if (!isAllowedItem(item)) {
          stop();
          push({ type: 'error', code: 'provider', message: `Codex tried to do something outside ${appName}, so ${appName} stopped it.` });
        }
        // Text after a tool call starts a part of its own.
        if (item.type === 'mcpToolCall') spoke = false;
        return;
      case 'item/agentMessage/delta': {
        const { itemId, delta } = params as { itemId: string; delta: string };
        streamed.add(itemId);
        text(itemId, delta);
        return;
      }
      case 'item/completed':
        if (item.type === 'agentMessage' && item.id && !streamed.has(item.id)) text(item.id, item.text ?? '');
        return;
      case 'thread/tokenUsage/updated': {
        const last = (params.tokenUsage as { last?: { inputTokens?: number; outputTokens?: number } } | undefined)?.last;
        push({ type: 'usage', inputTokens: last?.inputTokens ?? null, outputTokens: last?.outputTokens ?? null });
        return;
      }
      case 'turn/completed': {
        const { status, error } = (params.turn ?? {}) as { status?: string; error?: CodexTurnError | null };
        if (status === 'completed') push({ type: 'done', stopReason: 'end_turn', assistant: [] });
        else push({ type: 'error', code: errorCodeFor(error), message: error?.message ?? 'Codex stopped before it finished.' });
        return;
      }
      default:
        return;
    }
  };
}
