import crypto from 'node:crypto';
import { utilityProcess, type BrowserWindow, type UtilityProcess } from 'electron';
import { nowIso } from '@lumacast/kernel';
import {
  buildActionToolDefinitions,
  actionIdFromToolName,
  decodeActionParams,
  toolNameForAction,
  DEFAULT_MCP_PORT,
  findObject,
  findSlideItem,
  type AgentActionResponse,
  type AgentMcpInstructionFormat,
  type AgentMcpStatus,
  type AgentPrincipal,
  type AppSnapshot,
} from '@lumacast/protocol';
import { ACTION_METADATA, AGENT_WITHHELD_ACTION_IDS, type ActionId } from '@lumacast/commands';
import type { AgentActionBroker } from '../agent/action-broker';
import type { AgentConfigStore } from '../agent/agent-config-store';
import { serialiseToolResult } from '../agent/agent-runtime';
import { decideAction, hashMcpToken } from '../agent/permission-policy';
import { registerSecretForRedaction, unregisterSecretForRedaction } from '../redaction';
import type { McpAskAnswer, McpCallResult, McpCallTarget, McpHostCommand, McpHostCredential, McpHostEvent, McpResourceSpec, McpToolSpec } from './mcp-host-protocol';
import type { McpKeyStore } from './mcp-key-store';
import { plainText } from './plain-text';

/**
 * The main-process half of the MCP transport: forks `mcp-host.js`
 * (bundled by `electron.vite.config.ts`'s utility-host plugin), tells it which
 * tokens to accept, and answers every `call` event it forwards.
 *
 * Two kinds of client reach the one host:
 *
 * - Apps outside LumaCast share one key. Their calls follow the person's
 *   'apps' rules and run through the same `AgentActionBroker` the chat uses.
 *   When a rule says to ask, the question is put in the calling app, never in
 *   LumaCast, so nothing interrupts a show.
 * - Provider apps LumaCast runs for its own chat (`openChatSession`) get a
 *   token of their own, held only in memory. Their calls go to the chat, which
 *   does its own permissions, approval and dispatch.
 *
 * The host runs while either needs it, so a chat works with outside apps turned
 * off, and turning them off does not end a chat.
 *
 * Lifecycle mirrors the persistence/NDI utility-process hosts: fail-stop, no
 * auto-restart on an unexpected exit.
 */

const STOP_TIMEOUT_MS = 2_000;
const START_TIMEOUT_MS = 30_000;

/** How many apps are remembered; the least recently used one makes room for a new one. */
const MAX_LISTED_APPS = 20;
/** An app calling tools all day needs its last-used time on disk only this often. */
const APP_USE_WRITE_INTERVAL_MS = 60_000;

const ALLOW_IN_SETTINGS = `They can allow it in LumaCast under Settings › Assistant › Permissions › Apps on this ${process.platform === 'darwin' ? 'Mac' : 'computer'}.`;
const CANCELLED: McpCallResult = { ok: false, error: 'Cancelled' };

/** Resources listable via `resources/list`. Parameterized ones (playlist/{id}, item/{type}/{id}, slide/{id}[/image]) are read-only capabilities documented in the ADR, not enumerable — the host forwards any `resources/read` uri and main decides whether it maps to something real. */
const MCP_STATIC_RESOURCES: McpResourceSpec[] = [
  {
    uri: 'lumacast://project/overview',
    name: 'Project overview',
    description: 'Playlist/item counts and other project-level summary stats.',
    mimeType: 'application/json',
  },
  {
    uri: 'lumacast://playlists',
    name: 'Playlists',
    description: 'Every playlist in the project.',
    mimeType: 'application/json',
  },
];

export type McpServiceConfigStore = Pick<AgentConfigStore, 'load' | 'update' | 'setPermissions'>;
export type McpServiceKeyStore = Pick<McpKeyStore, 'getKey' | 'setKey'>;
export type McpServiceBroker = Pick<AgentActionBroker, 'request' | 'beginBatch' | 'endBatch'>;
export type McpHostFork = (
  modulePath: string,
  args: string[],
  options: { serviceName: string; stdio: 'pipe' },
) => UtilityProcess;

export interface McpServiceDeps {
  configStore: McpServiceConfigStore;
  keyStore: McpServiceKeyStore;
  broker: McpServiceBroker;
  getWindow: () => BrowserWindow | null;
  /** The project, for naming what an app wants to change. */
  getSnapshot: () => Promise<AppSnapshot>;
  /** Absolute path to the bundled `mcp-host.js`. */
  hostModulePath: string;
  /** Injectable `utilityProcess.fork` for tests; defaults to the real thing. */
  fork?: McpHostFork;
}

/** Runs one tool call from a chat's provider app. The chat does permissions, approval and dispatch itself. */
export type McpChatToolHandler = (toolName: string, args: unknown, signal: AbortSignal) => Promise<McpCallResult>;

/** A provider app's private way in to this server, for one chat. */
export interface McpChatSession {
  endpoint: string;
  /** Bearer token, held only in memory. It stops working when the session closes. */
  token: string;
  close(): void;
}

interface ConnectedSession {
  tokenHash: string;
  appName: string;
  canAsk: boolean;
  connected: boolean;
  /** Set for a chat's provider app, whose calls never touch the rules for outside apps. */
  chat: McpChatToolHandler | null;
}

interface PendingCall {
  sessionId: string;
  controller: AbortController;
  answer: ((answer: McpAskAnswer) => void) | null;
}

function endpointFor(port: number): string {
  return `http://127.0.0.1:${port}/mcp`;
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function toolSpecs(): McpToolSpec[] {
  return buildActionToolDefinitions((id) => !AGENT_WITHHELD_ACTION_IDS.has(id)).map(({ name, actionId, description, inputSchema }) => {
    const { risk } = ACTION_METADATA[actionId];
    return {
      name,
      description,
      inputSchema,
      // Going live and touching files count as destructive: neither is undone by undo.
      annotations: { readOnlyHint: risk === 'read', destructiveHint: risk !== 'read' && risk !== 'write' },
    };
  });
}

const MAX_NAMED = 3;

/** An id's object as a person knows it, in quotes. Empty when the project has nothing by that id. */
function nameOf(project: AppSnapshot | null, id: unknown): string {
  const item = findSlideItem(project, id)?.name;
  const name = findObject(project, id)?.name;
  return quoted(name && item ? `${name} in ${item}` : name);
}

function quoted(value: unknown): string {
  const text = plainText(value, 60).replaceAll('"', "'");
  return text && `"${text}"`;
}

/**
 * The part of the question that says what the action acts on: the things its
 * ids lead to, and whatever its parameters name outright. An id that leads
 * nowhere means nothing to a person, so it is left out.
 */
function describeParams(params: unknown, project: AppSnapshot | null): string {
  if (typeof params !== 'object' || params === null) return '';
  const input = params as Record<string, unknown>;
  const details: string[] = [];
  const target = nameOf(project, input.id);
  const name = quoted(input.name ?? input.title ?? input.label);
  if (target && name && target !== name) details.push(`${target} → ${name}`);
  else if (target || name) details.push(target || name);
  for (const [key, value] of Object.entries(input)) {
    if (key.endsWith('Id')) details.push(nameOf(project, value));
  }
  const filePath = plainText(input.path ?? input.filePath, 200);
  if (filePath) details.push(filePath);
  if (typeof input.enabled === 'boolean') details.push(input.enabled ? 'on' : 'off');
  const items = Object.entries(input).find(([key, value]) => /^(ids|inputs|.*Ids)$/.test(key) && Array.isArray(value))?.[1] as unknown[] | undefined;
  if (items) {
    const names = items.length <= MAX_NAMED ? items.map((id) => nameOf(project, id)) : [];
    if (names.length > 0 && names.every(Boolean)) details.push(...names);
    else details.push(items.length === 1 ? '1 item' : `${items.length} items`);
  }
  const shown = details.filter(Boolean);
  return shown.length > 0 ? ` (${shown.join(', ')})` : '';
}

/** `{mimeType, data}` extracted from a `data:<mime>;base64,<payload>` URL, or `null` when it doesn't parse. */
function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,([\s\S]*)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function extractDataUrl(result: unknown): string | null {
  if (result && typeof result === 'object' && 'dataUrl' in result) {
    const value = (result as { dataUrl?: unknown }).dataUrl;
    if (typeof value === 'string') return value;
  }
  return null;
}

/** Successful action results carrying a `dataUrl` (`slide.render`/`slide.renderContactSheet`) become image content; everything else is JSON text, capped the same way tool results are for the in-app assistant. */
function mapSuccessResult(result: unknown): McpCallResult {
  const dataUrl = extractDataUrl(result);
  if (dataUrl) {
    const parsed = parseDataUrl(dataUrl);
    if (parsed) return { ok: true, content: [{ type: 'image', data: parsed.data, mimeType: parsed.mimeType }] };
  }
  return { ok: true, content: [{ type: 'text', text: serialiseToolResult(result) }] };
}

/** Maps a `lumacast://` resource URI to the action + params that read it, or `null` for an unrecognized shape. */
function mapResourceUri(uri: string): { actionId: ActionId; params: unknown } | null {
  if (uri === 'lumacast://project/overview') return { actionId: 'project.getOverview' as ActionId, params: {} };
  if (uri === 'lumacast://playlists') return { actionId: 'playlist.list' as ActionId, params: {} };

  let match = /^lumacast:\/\/playlist\/([^/]+)$/.exec(uri);
  if (match) return { actionId: 'playlist.get' as ActionId, params: { id: match[1] } };

  match = /^lumacast:\/\/item\/(presentation|lyric)\/([^/]+)$/.exec(uri);
  if (match) {
    return {
      actionId: 'item.get' as ActionId,
      params: { ref: { type: match[1], id: match[2] }, includeSlides: true },
    };
  }

  // Checked before the bare slide pattern below, since both match a `/slide/<id>` prefix.
  match = /^lumacast:\/\/slide\/([^/]+)\/image$/.exec(uri);
  if (match) return { actionId: 'slide.render' as ActionId, params: { slideId: match[1] } };

  match = /^lumacast:\/\/slide\/([^/]+)$/.exec(uri);
  if (match) return { actionId: 'slide.get' as ActionId, params: { slideId: match[1], includeElements: true } };

  return null;
}

/** The action and raw parameters behind a call, or why there are none. */
function resolveTarget(target: McpCallTarget): { actionId: ActionId; params: unknown } | { error: string } {
  if (target.kind === 'resource') return mapResourceUri(target.uri) ?? { error: `Unknown resource: ${target.uri}` };
  const actionId = actionIdFromToolName(target.toolName);
  if (!actionId || AGENT_WITHHELD_ACTION_IDS.has(actionId)) return { error: `Unknown tool: ${target.toolName}` };
  return { actionId, params: target.params };
}

export class McpService {
  private readonly configStore: McpServiceConfigStore;
  private readonly keyStore: McpServiceKeyStore;
  private readonly broker: McpServiceBroker;
  private readonly getWindow: () => BrowserWindow | null;
  private readonly getSnapshot: () => Promise<AppSnapshot>;
  private readonly hostModulePath: string;
  private readonly fork: McpHostFork;

  private host: UtilityProcess | null = null;
  /** Known once the host is listening; `null` whenever it is not. */
  private port: number | null = null;
  private lastError: string | null = null;
  /** Whether outside apps are being served. The host can also be up for a chat alone. */
  private servingApps = false;
  private startup: { settled: Promise<boolean>; settle: (listening: boolean) => void } | null = null;
  private stopping: Promise<void> | null = null;
  private pendingStopResolve: (() => void) | null = null;
  /** Handlers of open chat sessions, by the hash of the token that reaches them. */
  private readonly chats = new Map<string, McpChatToolHandler>();
  private readonly sessions = new Map<string, ConnectedSession>();
  private readonly pendingCalls = new Map<string, PendingCall>();
  private readonly statusListeners = new Set<(status: AgentMcpStatus) => void>();

  constructor(deps: McpServiceDeps) {
    this.configStore = deps.configStore;
    this.keyStore = deps.keyStore;
    this.broker = deps.broker;
    this.getWindow = deps.getWindow;
    this.getSnapshot = deps.getSnapshot;
    this.hostModulePath = deps.hostModulePath;
    this.fork = deps.fork ?? ((modulePath, args, options) => utilityProcess.fork(modulePath, args, options));
  }

  /** Serves outside apps if the setting is on. Resolves once the host is forked, not once it is listening; `status()` reports that. */
  async start(): Promise<void> {
    this.servingApps = this.configStore.load().mcp.enabled;
    await this.syncHost();
  }

  /** A pending answer cannot authorise work in a different project. Keep the connections open. */
  cancelProjectCalls(): void {
    for (const call of this.pendingCalls.values()) call.controller.abort();
  }

  /** Stops everything, chat sessions included, for shutdown. */
  stop(): Promise<void> {
    this.servingApps = false;
    this.chats.clear();
    return this.syncHost();
  }

  /** Turns outside apps on or off. A chat session that is open carries on either way. */
  async setEnabled(enabled: boolean): Promise<AgentMcpStatus> {
    this.configStore.update({ mcp: { enabled } });
    this.servingApps = enabled;
    if (!enabled) this.endSessions((session) => session.chat === null);
    await this.syncHost();
    if (enabled) await this.startup?.settled;
    this.emitStatus();
    return this.status();
  }

  status(): AgentMcpStatus {
    const { mcp } = this.configStore.load();
    const connected = new Set([...this.sessions.values()].flatMap((session) => (!session.chat && session.connected ? [session.appName] : [])));
    return {
      enabled: mcp.enabled,
      running: this.servingApps && this.port !== null,
      endpoint: this.endpoint(),
      apps: mcp.apps
        .map((app) => ({ name: app.name, connected: connected.has(app.name), lastUsedAt: app.lastUsedAt }))
        .sort((a, b) => Number(b.connected) - Number(a.connected) || b.lastUsedAt.localeCompare(a.lastUsedAt)),
      lastError: this.servingApps ? this.lastError : null,
    };
  }

  onStatus(callback: (status: AgentMcpStatus) => void): () => void {
    this.statusListeners.add(callback);
    return () => {
      this.statusListeners.delete(callback);
    };
  }

  /** What the person pastes into another app. Makes the key the first time. */
  connectInstruction(format: AgentMcpInstructionFormat): string {
    const { keyHash } = this.configStore.load().mcp;
    const stored = keyHash === null ? null : this.keyStore.getKey();
    // A stored key the config does not know was revoked, so it must not come back.
    const key = stored !== null && hashMcpToken(stored) === keyHash ? stored : this.installNewKey();
    const header = `Authorization: Bearer ${key}`;
    if (format === 'claude-code') return `claude mcp add --transport http lumacast ${this.endpoint()} --header "${header}"`;
    return `Add LumaCast as an MCP server. It runs at ${this.endpoint()} and every request needs the header ${header}`;
  }

  /** The old key stops working even if a new one cannot be stored. */
  async resetKey(): Promise<AgentMcpStatus> {
    this.revokeKey();
    this.installNewKey();
    return this.status();
  }

  /**
   * Lets a provider app LumaCast runs reach its tools for one chat. Works with
   * outside apps turned off: the server then accepts session tokens only, and
   * stops when the last session closes.
   */
  async openChatSession(handler: McpChatToolHandler): Promise<McpChatSession> {
    const token = newToken();
    const tokenHash = hashMcpToken(token);
    registerSecretForRedaction(token);
    this.chats.set(tokenHash, handler);
    const close = (): void => {
      unregisterSecretForRedaction(token);
      if (!this.chats.delete(tokenHash)) return;
      this.endSessions((session) => session.tokenHash === tokenHash);
      void this.syncHost();
    };
    await this.syncHost();
    const listening = await this.startup?.settled;
    // `stop()` can end the session while the host is still starting.
    if (!listening || !this.chats.has(tokenHash)) {
      close();
      throw new Error(this.lastError ?? 'LumaCast couldn’t start its local server.');
    }
    return { endpoint: this.endpoint(), token, close };
  }

  // -------------------------------------------------------------------------
  // Key
  // -------------------------------------------------------------------------

  private revokeKey(): void {
    this.configStore.update({ mcp: { keyHash: null, apps: [] } });
    this.endSessions((session) => session.chat === null);
    this.pushCredentials();
    this.emitStatus();
  }

  private installNewKey(): string {
    const key = newToken();
    this.keyStore.setKey(key);
    // Whatever connected with an earlier key has to connect again.
    this.endSessions((session) => session.chat === null);
    this.configStore.update({ mcp: { keyHash: hashMcpToken(key), apps: [] } });
    this.pushCredentials();
    this.emitStatus();
    return key;
  }

  private credentials(): McpHostCredential[] {
    const { keyHash } = this.configStore.load().mcp;
    const chats = [...this.chats.keys()].map((tokenHash): McpHostCredential => ({ kind: 'chat', tokenHash }));
    return this.servingApps && keyHash !== null ? [{ kind: 'apps', tokenHash: keyHash }, ...chats] : chats;
  }

  private pushCredentials(): void {
    if (this.host && !this.stopping) this.postToHost({ type: 'set-credentials', credentials: this.credentials() });
  }

  private endpoint(): string {
    return endpointFor(this.port ?? this.configStore.load().mcp.port ?? DEFAULT_MCP_PORT);
  }

  // -------------------------------------------------------------------------
  // Host lifecycle
  // -------------------------------------------------------------------------

  private needsHost(): boolean {
    return this.servingApps || this.chats.size > 0;
  }

  /** Brings the host in line with who needs it: forked, stopped, or told which tokens count now. */
  private async syncHost(): Promise<void> {
    if (!this.needsHost()) {
      if (this.host) this.stopping ??= this.stopHost(this.host).finally(() => { this.stopping = null; });
      await this.stopping;
      return;
    }
    // Several callers can wait here; whatever is wanted once the old host is gone decides.
    while (this.stopping) await this.stopping;
    if (!this.needsHost()) return;
    if (this.host) this.pushCredentials();
    else this.startHost();
  }

  private startHost(): void {
    let host: UtilityProcess;
    try {
      host = this.fork(this.hostModulePath, [], { serviceName: 'mcp-host', stdio: 'pipe' });
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.emitStatus();
      return;
    }
    this.host = host;
    this.lastError = null;

    const timer = setTimeout(() => {
      if (this.host === host) this.failHost('The MCP server did not start in time.');
    }, START_TIMEOUT_MS);
    let settle!: (listening: boolean) => void;
    const settled = new Promise<boolean>((resolve) => {
      settle = (listening) => {
        clearTimeout(timer);
        resolve(listening);
      };
    });
    this.startup = { settled, settle };

    host.stdout?.on('data', (chunk: Buffer | string) => {
      console.log(`[mcp-host] ${String(chunk)}`);
    });
    host.stderr?.on('data', (chunk: Buffer | string) => {
      console.error(`[mcp-host] ${String(chunk)}`);
    });
    host.on('message', (event: McpHostEvent) => {
      if (this.host !== host || (this.pendingStopResolve && event.type !== 'stopped')) return;
      this.handleHostEvent(event);
    });
    host.on('exit', (code) => {
      if (this.host !== host) return;
      if (this.pendingStopResolve) this.pendingStopResolve();
      // Fail-stop: never auto-restarted. The user (or startup,
      // if `mcp.enabled`) triggers a fresh `start()`.
      else this.failHost(`The MCP server stopped unexpectedly (exit code ${String(code)}).`);
    });

    this.postToHost({
      type: 'start',
      port: this.configStore.load().mcp.port,
      credentials: this.credentials(),
      tools: toolSpecs(),
      resources: MCP_STATIC_RESOURCES,
    });
  }

  private async stopHost(host: UtilityProcess): Promise<void> {
    this.endSessions(() => true);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STOP_TIMEOUT_MS);
      this.pendingStopResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      this.postToHost({ type: 'stop' });
    });
    this.pendingStopResolve = null;
    this.discardHost(host);
    this.emitStatus();
  }

  private failHost(message: string): void {
    if (this.host) this.discardHost(this.host);
    this.lastError = message;
    this.emitStatus();
  }

  private discardHost(host: UtilityProcess): void {
    this.endSessions(() => true);
    // Detach before kill: the exit event can arrive after a replacement
    // host has started and belongs only to this instance.
    this.host = null;
    this.port = null;
    this.startup?.settle(false);
    this.startup = null;
    try {
      host.kill();
    } catch {
      // Already gone.
    }
  }

  /** Forgets sessions and cancels what they were doing, without waiting for the host to close them. */
  private endSessions(matches: (session: ConnectedSession) => boolean): void {
    for (const [sessionId, session] of [...this.sessions]) {
      if (matches(session)) this.endSession(sessionId);
    }
  }

  private endSession(sessionId: string): boolean {
    for (const call of [...this.pendingCalls.values()]) {
      if (call.sessionId === sessionId) call.controller.abort();
    }
    return this.sessions.delete(sessionId);
  }

  private postToHost(command: McpHostCommand): void {
    try {
      this.host?.postMessage(command);
    } catch (error) {
      console.error('[McpService] Failed to post to host:', error);
    }
  }

  private emitStatus(): void {
    const status = this.status();
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch (error) {
        console.warn('[McpService] Status listener threw:', error);
      }
    }
  }

  private handleHostEvent(event: McpHostEvent): void {
    switch (event.type) {
      case 'ready':
        this.port = event.port;
        this.lastError = null;
        this.startup?.settle(true);
        this.emitStatus();
        break;
      case 'error':
        // Before it is listening, an error means it never will be.
        if (this.port === null) {
          this.failHost(event.message);
          break;
        }
        this.lastError = event.message;
        this.emitStatus();
        break;
      case 'session-opened':
        this.openSession(event);
        break;
      case 'session-connected': {
        const session = this.sessions.get(event.sessionId);
        if (!session) break;
        session.connected = event.connected;
        if (!session.chat) this.emitStatus();
        break;
      }
      case 'session-closed': {
        const session = this.sessions.get(event.sessionId);
        if (this.endSession(event.sessionId) && !session?.chat) this.emitStatus();
        break;
      }
      case 'call':
        void this.handleCall(event);
        break;
      case 'ask-result':
        this.pendingCalls.get(event.requestId)?.answer?.(event.answer);
        break;
      case 'cancel-call':
        this.pendingCalls.get(event.requestId)?.controller.abort();
        break;
      case 'stopped':
        this.pendingStopResolve?.();
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  private openSession({ sessionId, tokenHash, appName, canAsk }: Extract<McpHostEvent, { type: 'session-opened' }>): void {
    const chat = this.chats.get(tokenHash) ?? null;
    // The token can be revoked while the host is still announcing the session.
    if (!chat && !this.acceptsApps(tokenHash)) return;
    this.sessions.set(sessionId, { tokenHash, appName, canAsk, connected: true, chat });
    if (chat) return;
    this.recordAppUse(appName);
    this.emitStatus();
  }

  private acceptsApps(tokenHash: string): boolean {
    const { mcp } = this.configStore.load();
    return this.servingApps && mcp.enabled && mcp.keyHash === tokenHash;
  }

  /** Returns whether the list on disk changed. */
  private recordAppUse(name: string): boolean {
    const { apps } = this.configStore.load().mcp;
    const known = apps.find((app) => app.name === name);
    if (known && Math.abs(Date.now() - Date.parse(known.lastUsedAt)) < APP_USE_WRITE_INTERVAL_MS) return false;
    const others = apps.filter((app) => app.name !== name);
    this.configStore.update({ mcp: { apps: [{ name, lastUsedAt: nowIso() }, ...others].slice(0, MAX_LISTED_APPS) } });
    return true;
  }

  // -------------------------------------------------------------------------
  // Calls
  // -------------------------------------------------------------------------

  private async handleCall({ requestId, sessionId, target }: Extract<McpHostEvent, { type: 'call' }>): Promise<void> {
    const host = this.host;
    const session = this.sessions.get(sessionId);
    const call: PendingCall = { sessionId, controller: new AbortController(), answer: null };
    this.pendingCalls.set(requestId, call);
    let result: McpCallResult;
    try {
      if (!session) result = { ok: false, error: 'This connection to LumaCast has ended.' };
      else if (session.chat) result = await this.executeChatCall(session.chat, target, call.controller.signal);
      else result = await this.executeCall(session, target, requestId, call);
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : 'MCP call failed' };
    } finally {
      this.pendingCalls.delete(requestId);
    }
    if (host === this.host && !this.stopping) this.postToHost({ type: 'call-result', requestId, result });
  }

  /** A resource is another way to name a read action, so the chat sees it as that tool. */
  private async executeChatCall(handler: McpChatToolHandler, target: McpCallTarget, signal: AbortSignal): Promise<McpCallResult> {
    const resolved = resolveTarget(target);
    if ('error' in resolved) return { ok: false, error: resolved.error };
    const result = await handler(toolNameForAction(resolved.actionId), resolved.params, signal);
    return signal.aborted ? CANCELLED : result;
  }

  private async executeCall(session: ConnectedSession, target: McpCallTarget, requestId: string, call: PendingCall): Promise<McpCallResult> {
    const { signal } = call.controller;
    if (!this.acceptsApps(session.tokenHash)) return { ok: false, error: 'LumaCast isn’t accepting other apps right now.' };
    if (this.recordAppUse(session.appName)) this.emitStatus();

    const resolved = resolveTarget(target);
    if ('error' in resolved) return { ok: false, error: resolved.error };
    const { actionId } = resolved;
    const params = decodeActionParams(actionId, resolved.params, { boundary: 'mcp-tool', operation: actionId, path: '' });

    const principal: AgentPrincipal = { kind: 'mcp', appName: session.appName };
    const blocked: McpCallResult = { ok: false, error: `The person has blocked this action for other apps in LumaCast. ${ALLOW_IN_SETTINGS}` };
    const decision = decideAction(this.configStore.load(), principal, actionId);
    if (decision === 'deny') return blocked;
    if (!this.hasWindow()) return { ok: false, error: 'LumaCast has no open window right now.' };

    if (decision === 'ask') {
      if (!session.canAsk) {
        return { ok: false, error: `This action needs the person’s OK, and this app can’t ask them for it. ${ALLOW_IN_SETTINGS}` };
      }
      // Without the names the question is vaguer, but it can still be asked.
      const project = await this.getSnapshot().catch(() => null);
      const answer = await this.askInApp(requestId, call, `Allow "${ACTION_METADATA[actionId].title}"${describeParams(params, project)} in LumaCast?`);
      // Minutes can pass before the answer, so nothing from before it still counts.
      if (signal.aborted) return CANCELLED;
      if (!this.acceptsApps(session.tokenHash)) return { ok: false, error: 'LumaCast isn’t accepting other apps right now.' };
      if (answer === 'no') return { ok: false, error: 'The person didn’t allow this, so LumaCast didn’t do it.' };
      if (decideAction(this.configStore.load(), principal, actionId) === 'deny') return blocked;
      if (answer === 'always') this.configStore.setPermissions('apps', { [actionId]: 'auto' });
    }

    const batchId = this.broker.beginBatch(principal);
    let response: AgentActionResponse;
    try {
      response = await this.broker.request({ principal, actionId, params, decision: 'auto', batchId }, { signal });
    } finally {
      this.broker.endBatch(batchId, principal);
    }

    if (signal.aborted) return CANCELLED;
    if (response.outcome === 'succeeded') return mapSuccessResult(response.result);
    if (response.outcome === 'failed') return { ok: false, error: response.error };
    if (response.outcome === 'denied') return { ok: false, error: `LumaCast refused this action (${response.reason})` };
    return CANCELLED;
  }

  /** Puts the question to the person in the calling app. The host gives up on it after a while; cancelling the call withdraws it. */
  private askInApp(requestId: string, call: PendingCall, message: string): Promise<McpAskAnswer> {
    const { signal } = call.controller;
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve('no');
        return;
      }
      call.answer = resolve;
      signal.addEventListener('abort', () => resolve('no'), { once: true });
      this.postToHost({ type: 'ask', requestId, message });
    });
  }

  private hasWindow(): boolean {
    const window = this.getWindow();
    return window !== null && !window.isDestroyed();
  }
}
