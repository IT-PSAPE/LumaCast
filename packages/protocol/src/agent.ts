import type { ActionId } from '@lumacast/commands';
import { ACTION_METADATA, AGENT_ACTION_IDS } from '@lumacast/commands';
import { fail, isRecord, expectString, expectEnum, rejectUnknownKeys, type CodecContext } from './codecs';

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/**
 * The LLM providers the in-app agent and the MCP server can be configured
 * against. `openai-compatible` covers any self-hosted or third-party
 * endpoint that speaks the OpenAI chat-completions wire format.
 */
export type AgentProviderId = 'anthropic' | 'openai' | 'google' | 'groq' | 'openrouter' | 'opencode' | 'openai-compatible';

export const AGENT_PROVIDER_IDS: readonly AgentProviderId[] = ['anthropic', 'openai', 'google', 'groq', 'openrouter', 'opencode', 'openai-compatible'];

/** Static display/config metadata for one provider, independent of any user's stored credentials. */
export interface AgentProviderInfo {
  id: AgentProviderId;
  label: string;
  /** Whether the user must supply their own base URL (no usable fixed endpoint). */
  requiresBaseUrl: boolean;
  defaultBaseUrl: string | null;
  docsUrl: string;
}

export const AGENT_PROVIDERS: readonly AgentProviderInfo[] = [
  { id: 'anthropic', label: 'Anthropic', requiresBaseUrl: false, defaultBaseUrl: null, docsUrl: 'https://docs.anthropic.com/en/api/getting-started' },
  { id: 'openai', label: 'OpenAI', requiresBaseUrl: false, defaultBaseUrl: null, docsUrl: 'https://platform.openai.com/docs/api-reference' },
  { id: 'google', label: 'Google (Gemini)', requiresBaseUrl: false, defaultBaseUrl: null, docsUrl: 'https://ai.google.dev/gemini-api/docs' },
  { id: 'groq', label: 'Groq', requiresBaseUrl: false, defaultBaseUrl: 'https://api.groq.com/openai/v1', docsUrl: 'https://console.groq.com/docs/openai' },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    requiresBaseUrl: false,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    docsUrl: 'https://openrouter.ai/docs',
  },
  {
    id: 'opencode',
    label: 'OpenCode Zen',
    requiresBaseUrl: false,
    defaultBaseUrl: 'https://opencode.ai/zen/v1',
    docsUrl: 'https://opencode.ai/docs/zen',
  },
  {
    id: 'openai-compatible',
    label: 'OpenAI-compatible',
    requiresBaseUrl: true,
    defaultBaseUrl: null,
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
];

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/** What happens when an agent calls an action: run it, ask the person first, or refuse. */
export type AgentPermissionDecision = 'auto' | 'ask' | 'deny';

export const AGENT_PERMISSION_DECISIONS: readonly AgentPermissionDecision[] = ['auto', 'ask', 'deny'];

/** Whose rules: LumaCast's own chat, or the apps on this computer that connect over MCP. */
export type AgentRuleSet = 'chat' | 'apps';

export const AGENT_RULE_SETS: readonly AgentRuleSet[] = ['chat', 'apps'];

/**
 * The rules a person has changed, one per action. An action that is missing
 * follows `defaultPermission`, so a new action or a revised default applies
 * without rewriting anyone's settings.
 */
export type AgentPermissionRules = Partial<Record<ActionId, AgentPermissionDecision>>;

export type AgentPermissions = Record<AgentRuleSet, AgentPermissionRules>;

/**
 * Reading never asks. In the chat, ordinary edits run (undo covers them) and
 * anything that deletes, goes live or touches files asks. Apps outside
 * LumaCast ask before every change.
 */
export function defaultPermission(ruleSet: AgentRuleSet, actionId: ActionId): AgentPermissionDecision {
  const { risk } = ACTION_METADATA[actionId];
  if (risk === 'read') return 'auto';
  if (risk === 'write') return ruleSet === 'chat' ? 'auto' : 'ask';
  return 'ask';
}

export function permissionFor(permissions: AgentPermissions, ruleSet: AgentRuleSet, actionId: ActionId): AgentPermissionDecision {
  return permissions[ruleSet][actionId] ?? defaultPermission(ruleSet, actionId);
}

/** Merges changed rules into a rule set, dropping any that match the default again. */
export function applyPermissionRules(ruleSet: AgentRuleSet, current: AgentPermissionRules, changes: AgentPermissionRules): AgentPermissionRules {
  const next = { ...current, ...changes };
  for (const actionId of Object.keys(next) as ActionId[]) {
    if (next[actionId] === defaultPermission(ruleSet, actionId)) delete next[actionId];
  }
  return next;
}

/** Every action refused, for a settings file that could not be read. */
export function blockedPermissions(): AgentPermissions {
  const rules = (): AgentPermissionRules => Object.fromEntries(AGENT_ACTION_IDS.map((id) => [id, 'deny' as const]));
  return { chat: rules(), apps: rules() };
}

/** An app that has connected over MCP, named as it introduced itself. */
export interface AgentMcpApp {
  name: string;
  lastUsedAt: string;
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** Persisted agent configuration: provider/model selection, custom instructions, and permission rules. */
export interface AgentConfig {
  version: 2;
  provider: AgentProviderId | null;
  model: string | null;
  baseUrl: string | null;
  /** Independent connection endpoints. Keys remain in safeStorage. */
  providerBaseUrls: Partial<Record<AgentProviderId, string | null>>;
  /** Providers reached through their own app on this computer instead of an API key. */
  providerApps: AgentProviderId[];
  /** The user's custom system instructions, prepended to every agent conversation. */
  instructions: string;
  permissions: AgentPermissions;
  mcp: {
    enabled: boolean;
    /**
     * Loopback TCP port the MCP host binds to. `null` means ephemeral (the
     * host asks the OS for a free port and reports back which one it got).
     * The default is a fixed, memorable port so a pasted instruction keeps
     * working across restarts; the host still falls back to an ephemeral
     * port itself if this one is already taken.
     */
    port: number | null;
    /**
     * SHA-256 (lowercase hex) of the one key every app connects with, so the
     * host can check a request without unlocking the stored key. `null` until
     * the first instruction is copied.
     */
    keyHash: string | null;
    /** Apps that have connected with the current key, most recent first. */
    apps: AgentMcpApp[];
  };
  /**
   * Absolute directories the user has granted for agent-originated filesystem
   * reads (import-by-path, document-text-extraction) — the same access a
   * user gesture like a picker or drop already has implicitly, extended to
   * an external agent that calls those tools directly. Enforced by
   * `PathAuthorizer` (`app/main/agent/path-authorization.ts`), not here.
   */
  filesystem: { allowedRoots: string[] };
}

/** Fixed default loopback port for the MCP host; see `AgentConfig.mcp.port`. */
export const DEFAULT_MCP_PORT = 43117;

export function createDefaultAgentConfig(): AgentConfig {
  return {
    version: 2,
    provider: null,
    model: null,
    baseUrl: null,
    providerBaseUrls: {},
    providerApps: [],
    instructions: '',
    permissions: { chat: {}, apps: {} },
    mcp: { enabled: false, port: DEFAULT_MCP_PORT, keyHash: null, apps: [] },
    filesystem: { allowedRoots: [] },
  };
}

/** A patch applied via `AgentConfigStore.update`. `version` is fixed; `mcp` merges shallowly rather than replacing wholesale. */
export type AgentConfigUpdate = Partial<Omit<AgentConfig, 'version' | 'mcp'>> & { mcp?: Partial<AgentConfig['mcp']> };

/** Resolve an endpoint for the actual request provider, including legacy single-provider config. */
export function agentProviderBaseUrl(config: AgentConfig, provider: AgentProviderId): string | null {
  const info = AGENT_PROVIDERS.find((entry) => entry.id === provider);
  if (provider !== 'opencode' && provider !== 'openai-compatible') return info?.defaultBaseUrl ?? null;
  const saved = config.providerBaseUrls[provider];
  if (saved !== undefined) return saved ?? info?.defaultBaseUrl ?? null;
  if (provider === config.provider && config.baseUrl) return config.baseUrl;
  return info?.defaultBaseUrl ?? null;
}

// ---------------------------------------------------------------------------
// Credentials and models
// ---------------------------------------------------------------------------

/** A provider's own app, found on this computer. */
export interface AgentProviderApp {
  /** The app's name as people know it, e.g. "Codex". */
  name: string;
  /** Whether the person is signed in to it with their plan. */
  signedIn: boolean;
}

/** How a provider is connected, without ever exposing a key. */
export interface AgentCredentialStatus {
  provider: AgentProviderId;
  /** What chats run on now: the provider's app, a stored key, or nothing. */
  connection: 'app' | 'key' | null;
  hasKey: boolean;
  /** Last 4 characters of the key, so the user can recognize which key is stored. */
  keyHint: string | null;
  /** The provider refused the stored key the last time it was used. */
  keyRejected: boolean;
  /** `null` when the provider has no app LumaCast can use, or it isn't installed. */
  app: AgentProviderApp | null;
}

/**
 * Who makes a model, independent of which provider serves it. OpenRouter and
 * OpenCode Zen resell models from many vendors under one API key, so the
 * picker shows the vendor's mark next to each model rather than the
 * provider's. `null` when nothing about the id, catalog name, or metadata
 * identifies one; the UI then shows no logo.
 */
export type AgentModelVendor =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'deepseek'
  | 'qwen'
  | 'mistral'
  | 'meta'
  | 'xai'
  | 'moonshot'
  | 'zai'
  | 'minimax'
  | 'cohere'
  | 'microsoft'
  | 'nvidia'
  | 'perplexity'
  | 'opencode';

export const AGENT_MODEL_VENDORS: readonly AgentModelVendor[] = [
  'anthropic',
  'openai',
  'google',
  'deepseek',
  'qwen',
  'mistral',
  'meta',
  'xai',
  'moonshot',
  'zai',
  'minimax',
  'cohere',
  'microsoft',
  'nvidia',
  'perplexity',
  'opencode',
];

/** OpenRouter-style `vendor/model` id prefixes and the vendor names catalogs put before a colon. */
const VENDOR_BY_PREFIX: Readonly<Record<string, AgentModelVendor>> = {
  anthropic: 'anthropic',
  openai: 'openai',
  google: 'google',
  deepseek: 'deepseek',
  qwen: 'qwen',
  alibaba: 'qwen',
  mistralai: 'mistral',
  mistral: 'mistral',
  'mistral ai': 'mistral',
  'meta-llama': 'meta',
  meta: 'meta',
  'x-ai': 'xai',
  xai: 'xai',
  moonshotai: 'moonshot',
  moonshot: 'moonshot',
  'moonshot ai': 'moonshot',
  'z-ai': 'zai',
  'z.ai': 'zai',
  zhipu: 'zai',
  thudm: 'zai',
  minimax: 'minimax',
  cohere: 'cohere',
  microsoft: 'microsoft',
  nvidia: 'nvidia',
  perplexity: 'perplexity',
  opencode: 'opencode',
};

/** Model-family name patterns, matched against the id with any `vendor/` prefix removed. */
const VENDOR_BY_FAMILY: readonly (readonly [RegExp, AgentModelVendor])[] = [
  [/^claude/, 'anthropic'],
  [/^(gpt|o[1-9](-|$)|chatgpt|codex|davinci|text-embedding)/, 'openai'],
  [/^(gemini|gemma|palm)/, 'google'],
  [/^deepseek/, 'deepseek'],
  [/^(qwen|qwq|qvq)/, 'qwen'],
  [/^(mistral|mixtral|codestral|ministral|magistral|devstral|pixtral)/, 'mistral'],
  [/^llama/, 'meta'],
  [/^grok/, 'xai'],
  [/^(kimi|moonshot)/, 'moonshot'],
  [/^glm/, 'zai'],
  [/^minimax/, 'minimax'],
  [/^command/, 'cohere'],
  [/^phi/, 'microsoft'],
  [/^nemotron/, 'nvidia'],
  [/^sonar/, 'perplexity'],
  [/^big-pickle/, 'opencode'],
];

/**
 * Best-effort vendor from a model id plus whatever the catalog said about
 * it: an OpenRouter `vendor/model` prefix, a models.dev `provider.npm`
 * package, a catalog name shaped like "Vendor: Model", then the model
 * family the id starts with. Pure and total — never throws, `null` when
 * nothing matches.
 */
export function inferModelVendor(modelId: string, hints: { name?: string | null; npm?: string | null } = {}): AgentModelVendor | null {
  const id = modelId.trim().toLowerCase();
  const slash = id.indexOf('/');
  const prefix = slash > 0 ? id.slice(0, slash) : null;
  if (prefix && VENDOR_BY_PREFIX[prefix]) return VENDOR_BY_PREFIX[prefix];

  const npm = (hints.npm ?? '').toLowerCase();
  if (npm.length > 0) {
    for (const [key, vendor] of Object.entries(VENDOR_BY_PREFIX)) {
      if (npm.includes(key)) return vendor;
    }
  }

  const name = (hints.name ?? '').toLowerCase();
  const colon = name.indexOf(':');
  if (colon > 0) {
    const vendorName = name.slice(0, colon).trim();
    if (VENDOR_BY_PREFIX[vendorName]) return VENDOR_BY_PREFIX[vendorName];
  }

  const family = prefix ? id.slice(prefix.length + 1) : id;
  for (const [pattern, vendor] of VENDOR_BY_FAMILY) {
    if (pattern.test(family)) return vendor;
  }
  return null;
}

const ACRONYM_TOKENS: Readonly<Record<string, string>> = {
  gpt: 'GPT',
  glm: 'GLM',
  ai: 'AI',
  vl: 'VL',
  moe: 'MoE',
  qwq: 'QwQ',
  qvq: 'QvQ',
  llm: 'LLM',
};

/**
 * A readable label for a model id when the provider's catalog offers no
 * display name: drops a `vendor/` prefix and OpenRouter variant suffixes
 * (`:free`, `:beta`, …), then title-cases the dash-separated words, so
 * `anthropic/claude-code-latest` reads "Claude Code Latest" and
 * `gpt-4o-mini` reads "GPT 4o Mini".
 */
export function prettifyModelId(modelId: string): string {
  const trimmed = modelId.trim();
  if (trimmed.length === 0) return modelId;
  const withoutPrefix = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : trimmed;
  const withoutVariant = withoutPrefix.replace(/:[a-z0-9-]+$/i, '');
  const words = withoutVariant.split(/[-_]+/).filter((word) => word.length > 0);
  if (words.length === 0) return trimmed;
  return words
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYM_TOKENS[lower]) return ACRONYM_TOKENS[lower];
      if (/^\d/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

/**
 * Normalises a catalog's display name for the picker: OpenRouter names
 * arrive as "Anthropic: Claude Sonnet 4 (free)" — the vendor is shown as a
 * logo and the price as a badge, so both decorations are dropped from the
 * text. Falls back to `prettifyModelId` when the name is blank.
 */
export function cleanCatalogModelName(name: string | null | undefined, modelId: string): string {
  const raw = (name ?? '').trim();
  if (raw.length === 0) return prettifyModelId(modelId);
  return raw
    .replace(/^[^:]{1,40}:\s+/, '')
    .replace(/\s*\((free|beta)\)\s*$/i, '')
    .trim() || prettifyModelId(modelId);
}

export interface AgentModelInfo {
  id: string;
  label: string;
  contextWindow: number | null;
  /** Maximum value for the provider's per-request output-token cap (`max_tokens`/`maxOutputTokens`), or `null` when the provider doesn't report one. */
  maxOutputTokens: number | null;
  supportsTools: boolean;
  /** Whether authoritative catalog metadata reports zero input and output cost for this model. */
  isFree: boolean;
  /** The model's maker, for the vendor mark next to its label; `null` when unknown. See `inferModelVendor`. */
  vendor: AgentModelVendor | null;
}

// ---------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------

function child(context: CodecContext, segment: string): CodecContext {
  return { ...context, path: context.path ? `${context.path}.${segment}` : segment };
}

function expectNullableString(value: unknown, context: CodecContext, field: string): void {
  if (value !== null && typeof value !== 'string') {
    fail(child(context, field), `must be a string or null, got ${typeof value === 'string' ? value : String(value)}`);
  }
}

/** `null` means ephemeral; otherwise a valid TCP port number. */
function decodeMcpPort(value: unknown, context: CodecContext, field: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    fail(child(context, field), `must be an integer between 1 and 65535, or null, got ${String(value)}`);
  }
  return value as number;
}

/** Unknown action ids are dropped, not refused: a rule for an action that no longer exists changes nothing. */
export function decodeAgentPermissionRules(value: unknown, context: CodecContext): AgentPermissionRules {
  if (!isRecord(value)) fail(context, 'permission rules must be an object');
  const known: ReadonlySet<string> = new Set(AGENT_ACTION_IDS);
  const rules: AgentPermissionRules = {};
  for (const [actionId, decision] of Object.entries(value)) {
    const decoded = expectEnum(decision, context, actionId, AGENT_PERMISSION_DECISIONS);
    if (known.has(actionId)) rules[actionId as ActionId] = decoded;
  }
  return rules;
}

function decodeProviderBaseUrls(value: unknown, context: CodecContext): AgentConfig['providerBaseUrls'] {
  if (!isRecord(value)) fail(context, 'must be an object');
  const result: AgentConfig['providerBaseUrls'] = {};
  for (const [key, baseUrl] of Object.entries(value)) {
    const provider = expectEnum(key, context, 'provider', AGENT_PROVIDER_IDS);
    expectNullableString(baseUrl, context, key);
    result[provider] = baseUrl as string | null;
  }
  return result;
}

function decodeArray<T>(value: unknown, context: CodecContext, field: string, decode: (entry: unknown, context: CodecContext) => T): T[] {
  if (!Array.isArray(value)) fail(child(context, field), `must be an array, got ${String(value)}`);
  return value.map((entry, index) => decode(entry, child(context, `${field}[${index}]`)));
}

function decodeFilesystemConfig(value: unknown, context: CodecContext): AgentConfig['filesystem'] {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['allowedRoots']);
  return { allowedRoots: decodeArray(value.allowedRoots, context, 'allowedRoots', (root, at) => expectString(root, at, 'path')) };
}

function decodeMcpApp(value: unknown, context: CodecContext): AgentMcpApp {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['name', 'lastUsedAt']);
  return { name: expectString(value.name, context, 'name'), lastUsedAt: expectString(value.lastUsedAt, context, 'lastUsedAt') };
}

function decodeMcpEnabled(value: Record<string, unknown>, context: CodecContext): boolean {
  if (typeof value.enabled !== 'boolean') fail(child(context, 'enabled'), `must be a boolean, got ${String(value.enabled)}`);
  return value.enabled;
}

/** The fields version 1 and version 2 store the same way. */
function decodeSharedConfig(value: Record<string, unknown>, context: CodecContext) {
  if (value.provider !== null) expectEnum(value.provider, context, 'provider', AGENT_PROVIDER_IDS);
  expectNullableString(value.model, context, 'model');
  expectNullableString(value.baseUrl, context, 'baseUrl');
  return {
    version: 2 as const,
    provider: value.provider as AgentProviderId | null,
    model: value.model as string | null,
    baseUrl: value.baseUrl as string | null,
    providerBaseUrls: value.providerBaseUrls === undefined ? {} : decodeProviderBaseUrls(value.providerBaseUrls, child(context, 'providerBaseUrls')),
    instructions: expectString(value.instructions, context, 'instructions'),
    filesystem: value.filesystem === undefined ? { allowedRoots: [] } : decodeFilesystemConfig(value.filesystem, child(context, 'filesystem')),
  };
}

/**
 * Reads a version 1 file, where permissions were one decision per risk class
 * and every MCP client had its own token.
 *
 * The untouched default there allowed everything and relied on a separate
 * "an output is live" prompt, so it maps to today's defaults. A matrix someone
 * changed is carried over action by action; "allow" for live actions stays an
 * ask when that prompt was on. Client tokens are not carried over: they held
 * their own permissions, so each app is connected again with the new key.
 */
function migrateConfigV1(value: Record<string, unknown>, context: CodecContext): AgentConfig {
  const inAppContext = child(context, 'inApp');
  if (!isRecord(value.inApp)) fail(inAppContext, 'must be an object');
  const matrixContext = child(inAppContext, 'matrix');
  if (!isRecord(value.inApp.matrix)) fail(matrixContext, 'must be an object');
  const matrix = value.inApp.matrix;
  const decisions = Object.fromEntries((['read', 'write', 'destructive', 'broadcast', 'filesystem'] as const)
    .map((risk) => [risk, expectEnum(matrix[risk], matrixContext, risk, AGENT_PERMISSION_DECISIONS)]));
  if (typeof value.inApp.showSafetyInterlock !== 'boolean') fail(inAppContext, 'showSafetyInterlock must be a boolean');
  const untouched = Object.values(decisions).every((decision) => decision === 'auto');
  if (value.inApp.showSafetyInterlock && decisions.broadcast === 'auto') decisions.broadcast = 'ask';
  const chat = untouched ? {} : applyPermissionRules('chat', {}, Object.fromEntries(
    AGENT_ACTION_IDS.map((id) => [id, decisions[ACTION_METADATA[id].risk]]),
  ));

  const mcpContext = child(context, 'mcp');
  if (!isRecord(value.mcp)) fail(mcpContext, 'must be an object');
  return {
    ...decodeSharedConfig(value, context),
    providerApps: [],
    permissions: { chat, apps: {} },
    mcp: {
      enabled: decodeMcpEnabled(value.mcp, mcpContext),
      port: value.mcp.port === undefined ? DEFAULT_MCP_PORT : decodeMcpPort(value.mcp.port, mcpContext, 'port'),
      keyHash: null,
      apps: [],
    },
  };
}

/** Full-object decoder for `AgentConfig`. Used to validate the persisted config file on load; upgrades version 1 files. */
export function decodeAgentConfig(value: unknown, context: CodecContext): AgentConfig {
  if (!isRecord(value)) fail(context, 'agent config must be an object');
  if (value.version === 1) return migrateConfigV1(value, context);
  if (value.version !== 2) fail(child(context, 'version'), `must be 2, got ${String(value.version)}`);
  rejectUnknownKeys(value, context, ['version', 'provider', 'model', 'baseUrl', 'providerBaseUrls', 'providerApps', 'instructions', 'permissions', 'mcp', 'filesystem']);

  const permissionsContext = child(context, 'permissions');
  if (!isRecord(value.permissions)) fail(permissionsContext, 'must be an object');
  rejectUnknownKeys(value.permissions, permissionsContext, AGENT_RULE_SETS);

  const mcpContext = child(context, 'mcp');
  if (!isRecord(value.mcp)) fail(mcpContext, 'must be an object');
  rejectUnknownKeys(value.mcp, mcpContext, ['enabled', 'port', 'keyHash', 'apps']);
  expectNullableString(value.mcp.keyHash, mcpContext, 'keyHash');

  return {
    ...decodeSharedConfig(value, context),
    providerApps: decodeArray(value.providerApps, context, 'providerApps', (id, at) => expectEnum(id, at, 'provider', AGENT_PROVIDER_IDS)),
    permissions: {
      chat: decodeAgentPermissionRules(value.permissions.chat, child(permissionsContext, 'chat')),
      apps: decodeAgentPermissionRules(value.permissions.apps, child(permissionsContext, 'apps')),
    },
    mcp: {
      enabled: decodeMcpEnabled(value.mcp, mcpContext),
      port: decodeMcpPort(value.mcp.port, mcpContext, 'port'),
      keyHash: value.mcp.keyHash as string | null,
      apps: decodeArray(value.mcp.apps, mcpContext, 'apps', decodeMcpApp),
    },
  };
}

/** Permission rules, provider apps, folder grants and the MCP server go through their dedicated main-process handlers. */
export type AgentSettingsUpdate = Omit<AgentConfigUpdate, 'mcp' | 'filesystem' | 'permissions' | 'providerApps'>;

export function decodeAgentConfigUpdate(value: unknown, context: CodecContext): AgentSettingsUpdate {
  if (!isRecord(value)) fail(context, 'agent config update must be an object');
  rejectUnknownKeys(value, context, ['provider', 'model', 'baseUrl', 'providerBaseUrls', 'instructions']);

  const update: AgentSettingsUpdate = {};
  if (value.providerBaseUrls !== undefined) update.providerBaseUrls = decodeProviderBaseUrls(value.providerBaseUrls, child(context, 'providerBaseUrls'));

  if (value.provider !== undefined) {
    if (value.provider !== null) expectEnum(value.provider, context, 'provider', AGENT_PROVIDER_IDS);
    update.provider = value.provider as AgentProviderId | null;
  }
  if (value.model !== undefined) {
    expectNullableString(value.model, context, 'model');
    update.model = value.model as string | null;
  }
  if (value.baseUrl !== undefined) {
    expectNullableString(value.baseUrl, context, 'baseUrl');
    update.baseUrl = value.baseUrl as string | null;
  }
  if (value.instructions !== undefined) {
    expectString(value.instructions, context, 'instructions');
    update.instructions = value.instructions as string;
  }

  return update;
}
