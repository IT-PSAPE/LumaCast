// LumaCast's side of the assistant's permission rules: which actions they can
// name, what happens before anyone changes one, and settings files from before
// rules were per action.
import { AGENT_PERMISSION_DECISIONS, createAgentRules, DEFAULT_MCP_PORT, type AgentRules } from '@lumacast/agent-model';
import { ACTION_METADATA, actionArea, AGENT_ACTION_IDS, type ActionId } from '@lumacast/commands';
import { child, expectEnum, fail, isRecord, type CodecContext } from '@lumacast/kernel';
import type { RendererActionParams } from './action-bindings';

/**
 * Reading never asks. In the chat, ordinary edits run (undo covers them) and
 * anything that deletes, goes live or touches files asks. Apps outside
 * LumaCast ask before every change.
 */
const rules = createAgentRules(AGENT_ACTION_IDS, (ruleSet, actionId) => {
  const { risk } = ACTION_METADATA[actionId as ActionId];
  if (risk === 'read') return 'auto';
  if (risk === 'write') return ruleSet === 'chat' ? 'auto' : 'ask';
  return 'ask';
}, {
  areaOf: (id) => actionArea(id as ActionId),
  newToOldFiles: ['preview.render', 'output.getLive', 'timer.list'] satisfies ActionId[],
  // A picture of something shows more than its entry in a list, so who may not list it may not see it.
  alsoFollows: (id, params) => (id === 'preview.render' ? previewedTypes(params).map((type) => LIST_OF[type]) : []),
});

const LIST_OF = { media: 'media.list', theme: 'theme.list', overlay: 'overlay.list', stage: 'stage.list' } as const satisfies Record<RendererActionParams['preview.render']['items'][number]['type'], ActionId>;

/** Every type when they cannot be read, so that a malformed call is never the looser one. */
function previewedTypes(params: unknown): (keyof typeof LIST_OF)[] {
  const all = Object.keys(LIST_OF) as (keyof typeof LIST_OF)[];
  const items = isRecord(params) && Array.isArray(params.items) ? params.items : null;
  return items ? all.filter((type) => items.some((item) => isRecord(item) && item.type === type)) : all;
}

export const agentRules: AgentRules = {
  ...rules,
  decodeConfig: (value, context) => rules.decodeConfig(isRecord(value) && value.version === 1 ? upgradeConfigV1(value, context) : value, context),
};

/**
 * Rewrites a version 1 file as version 2, for that decoder to check. Version 1
 * held one decision per risk class, and a token for every MCP client.
 *
 * The untouched default there allowed everything and relied on a separate
 * "an output is live" prompt, so it maps to today's defaults. A matrix someone
 * changed is carried over action by action; "allow" for live actions stays an
 * ask when that prompt was on. Client tokens are not carried over: they held
 * their own permissions, so each app is connected again with the new key.
 */
function upgradeConfigV1(value: Record<string, unknown>, context: CodecContext): Record<string, unknown> {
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
  const chat = untouched ? {} : rules.apply('chat', {}, Object.fromEntries(
    AGENT_ACTION_IDS.map((id) => [id, decisions[ACTION_METADATA[id].risk]]),
  ));

  const mcpContext = child(context, 'mcp');
  if (!isRecord(value.mcp)) fail(mcpContext, 'must be an object');
  return {
    version: 2,
    provider: value.provider,
    model: value.model,
    baseUrl: value.baseUrl,
    providerBaseUrls: value.providerBaseUrls,
    providerApps: [],
    instructions: value.instructions,
    permissions: { chat, apps: {} },
    // One decision per risk class covers every tool there is, however new.
    seenTools: AGENT_ACTION_IDS,
    mcp: { enabled: value.mcp.enabled, port: value.mcp.port === undefined ? DEFAULT_MCP_PORT : value.mcp.port, keyHash: null, apps: [] },
    filesystem: value.filesystem,
  };
}
