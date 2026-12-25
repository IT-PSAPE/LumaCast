// The wire contract for the in-app agent runtime: the streamed events one
// agent run emits, and the input shape of every `agent:*` RPC the renderer
// can call.
//
// The renderer drives the model loop that lives in main; how an app runs its
// own tools is its own contract. Model calls, provider credentials, and
// filesystem authorization all stay in main; the renderer only sends text,
// receives stream events, and renders them.
//
// Every input type here has a decoder below: these values originate in the
// renderer, the untrusted side, so each `agent:*` handler
// decodes before it touches a store, a provider, or the filesystem.
import { child, expectBoolean, expectEnum, expectNonEmptyString, expectString, fail, isRecord, rejectUnknownKeys, type CodecContext, type Id } from '@lumacast/kernel';
import { AGENT_PROVIDER_IDS, type AgentCredentialStatus, type AgentProviderId } from './config';
import { AGENT_RULE_SETS, type AgentPermissionRules, type AgentRuleSet } from './permissions';
import type { AgentMessage, AgentMessagePart } from './threads';

// ---------------------------------------------------------------------------
// Run events
// ---------------------------------------------------------------------------

/**
 * Why a run stopped producing output. `not-configured`/`no-credential`/
 * `invalid-model`/`agent-disabled` are precondition failures raised before any
 * provider call, `no-pictures` when the model cannot take the ones sent; the
 * rest mirror `@lumacast/agent-host`'s `ProviderErrorCode` plus `internal` for a bug in the loop
 * itself.
 */
export type AgentRunErrorCode =
  | 'not-configured'
  | 'no-credential'
  | 'invalid-model'
  | 'agent-disabled'
  | 'no-pictures'
  | 'auth'
  | 'rate_limit'
  | 'network'
  | 'provider'
  | 'aborted'
  | 'internal';

export const AGENT_RUN_ERROR_CODES: readonly AgentRunErrorCode[] = [
  'not-configured',
  'no-credential',
  'invalid-model',
  'agent-disabled',
  'no-pictures',
  'auth',
  'rate_limit',
  'network',
  'provider',
  'aborted',
  'internal',
];

export type AgentRunFinishReason = 'completed' | 'stopped' | 'error' | 'max_iterations';

/**
 * One streamed update from an in-flight agent run, delivered over
 * `AGENT_EVENTS.threadEvent`. A run always ends with exactly one
 * `run_finished`, and always emits `message_completed` for its assistant
 * message first — even when it failed — so the renderer never has to
 * reconcile a half-streamed message against the persisted thread.
 */
export type AgentThreadEvent =
  | { type: 'run_started'; threadId: Id; runId: string; assistantMessageId: Id }
  | { type: 'text_delta'; threadId: Id; messageId: Id; text: string }
  | { type: 'tool_call_updated'; threadId: Id; messageId: Id; part: Extract<AgentMessagePart, { type: 'tool_call' }> }
  | { type: 'message_completed'; threadId: Id; message: AgentMessage }
  | { type: 'run_error'; threadId: Id; code: AgentRunErrorCode; message: string }
  | { type: 'run_finished'; threadId: Id; runId: string; reason: AgentRunFinishReason };

// ---------------------------------------------------------------------------
// RPC input shapes
// ---------------------------------------------------------------------------

export interface AgentSendMessageInput {
  threadId: Id;
  text: string;
  /** Files from `agentAttachFiles`, by id. */
  attachmentIds?: string[];
}

/**
 * A file read into main for the next message. The renderer names it by `id`;
 * its text stays in main until the message is sent.
 */
export interface AgentAttachment {
  id: string;
  name: string;
  /** A picture, as a data URL to show in the message box. */
  picture?: string;
}

export interface AgentAttachFilesInput {
  /** Dropped files, by path. Leave out both to open a file dialog. */
  paths?: string[];
  /** Things from the app itself, by the app's own ids. */
  items?: string[];
}

export interface AgentAttachFilesResult {
  attachments: AgentAttachment[];
  /** Files that could not be read, with a reason a person can act on. */
  failed: { name: string; message: string }[];
}

export interface AgentPictureInput {
  threadId: Id;
  pictureId: string;
}

/** Addresses one thread, for the RPCs whose only argument is which thread. */
export interface AgentThreadIdInput {
  id: Id;
}

export interface AgentRenameThreadInput {
  id: Id;
  title: string;
}

/** `null`/`null` clears the per-thread override and falls back to the config's provider/model. */
export interface AgentSetThreadModelInput {
  id: Id;
  provider: AgentProviderId | null;
  model: string | null;
}

export interface AgentSetCredentialInput {
  provider: AgentProviderId;
  apiKey: string;
}

/** A key is checked with the provider before it is saved, so a refused one is never stored. */
export type AgentSetCredentialResult =
  | { ok: true; statuses: AgentCredentialStatus[] }
  | { ok: false; reason: 'rejected' | 'unreachable'; message: string };

export interface AgentProviderInput {
  provider: AgentProviderId;
}

export interface AgentUseProviderAppInput {
  provider: AgentProviderId;
  use: boolean;
}

/** Changes some of one rule set's rules; actions left out keep theirs. */
export interface AgentSetPermissionsInput {
  ruleSet: AgentRuleSet;
  rules: AgentPermissionRules;
}

export interface AgentListModelsInput {
  provider: AgentProviderId;
  baseUrl?: string | null;
  /** Bypass the saved catalog when the user explicitly asks to refresh. */
  refresh?: boolean;
}

export interface AgentValidateModelInput {
  provider: AgentProviderId;
  model: string;
  baseUrl?: string | null;
}

/**
 * `unknown` means the provider offers no way to check — not that the model is
 * bad. `no-pictures`: it is there, but it can't look at pictures, which the
 * assistant needs to check its work.
 */
export type AgentModelValidation = 'valid' | 'not-found' | 'no-pictures' | 'unknown';

export interface AgentFilesystemRootInput {
  path: string;
}

// ---------------------------------------------------------------------------
// MCP host
// ---------------------------------------------------------------------------

export interface AgentMcpStatus {
  enabled: boolean;
  running: boolean;
  /** The running server's address, or the one it will use when it starts. */
  endpoint: string;
  /** For an app reached through a program instead of its address: the command that starts it. */
  command?: string;
  /** Apps that have connected with the current key, connected ones first. */
  apps: { name: string; connected: boolean; lastUsedAt: string }[];
  lastError: string | null;
}

export interface AgentMcpEnabledInput {
  enabled: boolean;
}

/**
 * What to put on the clipboard: the instruction any app can follow, or Claude
 * Code's Terminal command. Main writes both itself, because they carry the
 * key and the renderer never needs to hold it.
 */
export type AgentMcpInstructionFormat = 'instruction' | 'claude-code';

export interface AgentCopyMcpInstructionInput {
  format: AgentMcpInstructionFormat;
}

// ---------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------

function expectRecord(value: unknown, context: CodecContext, what: string): Record<string, unknown> {
  if (!isRecord(value)) fail(context, `${what} must be an object`);
  return value;
}

function decodeStrings(value: unknown, context: CodecContext, field: string): string[] {
  if (!Array.isArray(value)) fail(child(context, field), `must be an array, got ${String(value)}`);
  return value.map((entry, index) => expectNonEmptyString(entry, context, `${field}[${index}]`));
}

/** Optional `baseUrl`: absent and explicit `null` both mean "use the provider default". */
function decodeOptionalBaseUrl(value: unknown, context: CodecContext): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return expectString(value, context, 'baseUrl');
}

export function decodeAgentSendMessageInput(value: unknown, context: CodecContext): AgentSendMessageInput {
  const record = expectRecord(value, context, 'agent send message input');
  rejectUnknownKeys(record, context, ['threadId', 'text', 'attachmentIds']);
  const input: AgentSendMessageInput = {
    threadId: expectNonEmptyString(record.threadId, context, 'threadId') as Id,
    text: expectString(record.text, context, 'text'),
  };
  if (record.attachmentIds !== undefined) input.attachmentIds = decodeStrings(record.attachmentIds, context, 'attachmentIds');
  return input;
}

export function decodeAgentAttachFilesInput(value: unknown, context: CodecContext): AgentAttachFilesInput {
  const record = expectRecord(value, context, 'agent attach files input');
  rejectUnknownKeys(record, context, ['paths', 'items']);
  return {
    ...(record.paths === undefined ? {} : { paths: decodeStrings(record.paths, context, 'paths') }),
    ...(record.items === undefined ? {} : { items: decodeStrings(record.items, context, 'items') }),
  };
}

export function decodeAgentPictureInput(value: unknown, context: CodecContext): AgentPictureInput {
  const record = expectRecord(value, context, 'agent picture input');
  rejectUnknownKeys(record, context, ['threadId', 'pictureId']);
  return {
    threadId: expectNonEmptyString(record.threadId, context, 'threadId') as Id,
    pictureId: expectNonEmptyString(record.pictureId, context, 'pictureId'),
  };
}

export function decodeAgentThreadIdInput(value: unknown, context: CodecContext): AgentThreadIdInput {
  const record = expectRecord(value, context, 'agent thread id input');
  rejectUnknownKeys(record, context, ['id']);
  return { id: expectNonEmptyString(record.id, context, 'id') as Id };
}

export function decodeAgentRenameThreadInput(value: unknown, context: CodecContext): AgentRenameThreadInput {
  const record = expectRecord(value, context, 'agent rename thread input');
  rejectUnknownKeys(record, context, ['id', 'title']);
  return {
    id: expectNonEmptyString(record.id, context, 'id') as Id,
    title: expectString(record.title, context, 'title'),
  };
}

/**
 * `AgentThreadCreateInput` lives in `threads.ts` (the store's own
 * vocabulary); its decoder lives here with the rest of the RPC trust
 * boundary rather than there, because the store is only ever fed values that
 * already crossed this boundary.
 */
export function decodeAgentThreadCreateInput(
  value: unknown,
  context: CodecContext,
): { title?: string; provider: AgentProviderId | null; model: string | null } {
  const record = expectRecord(value, context, 'agent thread create input');
  rejectUnknownKeys(record, context, ['title', 'provider', 'model']);
  const provider = record.provider === null ? null : expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS);
  const model = record.model === null ? null : expectString(record.model, context, 'model');
  if (record.title === undefined) return { provider, model };
  return { title: expectString(record.title, context, 'title'), provider, model };
}

export function decodeAgentSetThreadModelInput(value: unknown, context: CodecContext): AgentSetThreadModelInput {
  const record = expectRecord(value, context, 'agent set thread model input');
  rejectUnknownKeys(record, context, ['id', 'provider', 'model']);
  return {
    id: expectNonEmptyString(record.id, context, 'id') as Id,
    provider: record.provider === null ? null : expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS),
    model: record.model === null ? null : expectString(record.model, context, 'model'),
  };
}

export function decodeAgentSetCredentialInput(value: unknown, context: CodecContext): AgentSetCredentialInput {
  const record = expectRecord(value, context, 'agent set credential input');
  rejectUnknownKeys(record, context, ['provider', 'apiKey']);
  return {
    provider: expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS),
    apiKey: expectNonEmptyString(record.apiKey, context, 'apiKey'),
  };
}

export function decodeAgentProviderInput(value: unknown, context: CodecContext): AgentProviderInput {
  const record = expectRecord(value, context, 'agent provider input');
  rejectUnknownKeys(record, context, ['provider']);
  return { provider: expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS) };
}

export function decodeAgentListModelsInput(value: unknown, context: CodecContext): AgentListModelsInput {
  const record = expectRecord(value, context, 'agent list models input');
  rejectUnknownKeys(record, context, ['provider', 'baseUrl', 'refresh']);
  const provider = expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS);
  const baseUrl = decodeOptionalBaseUrl(record.baseUrl, context);
  const input: AgentListModelsInput = baseUrl === undefined ? { provider } : { provider, baseUrl };
  if (record.refresh !== undefined) {
    if (typeof record.refresh !== 'boolean') fail(context, 'refresh must be a boolean');
    input.refresh = record.refresh as boolean;
  }
  return input;
}

export function decodeAgentValidateModelInput(value: unknown, context: CodecContext): AgentValidateModelInput {
  const record = expectRecord(value, context, 'agent validate model input');
  rejectUnknownKeys(record, context, ['provider', 'model', 'baseUrl']);
  const provider = expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS);
  const model = expectNonEmptyString(record.model, context, 'model');
  const baseUrl = decodeOptionalBaseUrl(record.baseUrl, context);
  return baseUrl === undefined ? { provider, model } : { provider, model, baseUrl };
}

export function decodeAgentFilesystemRootInput(value: unknown, context: CodecContext): AgentFilesystemRootInput {
  const record = expectRecord(value, context, 'agent filesystem root input');
  rejectUnknownKeys(record, context, ['path']);
  return { path: expectNonEmptyString(record.path, context, 'path') };
}

export function decodeAgentUseProviderAppInput(value: unknown, context: CodecContext): AgentUseProviderAppInput {
  const record = expectRecord(value, context, 'agent use provider app input');
  rejectUnknownKeys(record, context, ['provider', 'use']);
  return {
    provider: expectEnum(record.provider, context, 'provider', AGENT_PROVIDER_IDS),
    use: expectBoolean(record.use, context, 'use'),
  };
}

export function decodeAgentSetPermissionsInput(
  value: unknown,
  context: CodecContext,
  decodeRules: (value: unknown, context: CodecContext) => AgentPermissionRules,
): AgentSetPermissionsInput {
  const record = expectRecord(value, context, 'agent set permissions input');
  rejectUnknownKeys(record, context, ['ruleSet', 'rules']);
  return {
    ruleSet: expectEnum(record.ruleSet, context, 'ruleSet', AGENT_RULE_SETS),
    rules: decodeRules(record.rules, child(context, 'rules')),
  };
}

export function decodeAgentMcpEnabledInput(value: unknown, context: CodecContext): AgentMcpEnabledInput {
  const record = expectRecord(value, context, 'agent mcp enabled input');
  rejectUnknownKeys(record, context, ['enabled']);
  return { enabled: expectBoolean(record.enabled, context, 'enabled') };
}

export function decodeAgentCopyMcpInstructionInput(value: unknown, context: CodecContext): AgentCopyMcpInstructionInput {
  const record = expectRecord(value, context, 'agent copy mcp instruction input');
  rejectUnknownKeys(record, context, ['format']);
  return { format: expectEnum(record.format, context, 'format', ['instruction', 'claude-code'] as const) };
}
