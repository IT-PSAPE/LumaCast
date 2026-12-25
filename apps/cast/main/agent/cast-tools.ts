import { ACTION_METADATA, AGENT_WITHHELD_ACTION_IDS, type ActionId } from '@lumacast/commands';
import { serialiseToolResult, type AgentAppInfo, type AgentConfigStore, type AgentTools } from '@lumacast/agent-host';
import { actionIdFromToolName, agentRules, buildActionToolDefinitions, decodeActionParams, toolNameForAction } from '@lumacast/protocol';
import type { AgentActionBroker } from './action-broker';
import { takePicture } from './action-pictures';
import { decideAction } from './permission-policy';

const SYSTEM_PREAMBLE = [
  'You are the assistant built into LumaCast, a live presentation application.',
  'The user may be mid-service or mid-show while you work.',
  '',
  'Act through the tools you are given; do not describe changes you have not made.',
  '',
  'Look before you act. Use project_search, the *_list tools, and the *_get tools to find the',
  'real ids of playlists, items, slides, elements, media, themes, overlays, and stages before you',
  'change anything. Never guess or invent an id.',
  '',
  'To check slides, look at the whole presentation or lyric in one grid, then at a slide alone.',
  'Playlists, automations, timers and settings cannot be seen: list or get them again to check them.',
  'Taking something live is only done when output_getLive says so.',
  '',
  'Refer to media by its assetId, never by a file path or a URL.',
  '',
  'Destructive and broadcast actions (deleting things, taking a slide live, enabling an output)',
  'may prompt the user before they run. Say what you intend to do before you do it, so the prompt',
  'is not a surprise.',
  '',
  'Keep replies short — a sentence or two. When a task spans several steps, do all of them in one',
  'turn rather than asking the user to confirm each step.',
].join('\n');
export const CAST_ASSISTANT: AgentAppInfo = { name: 'LumaCast', preamble: SYSTEM_PREAMBLE };

/**
 * LumaCast's actions as the assistant's tools. The effects run in the
 * renderer: the broker sends each action there, so an agent's writes land in
 * the same undo history and the same mutation queue as the user's own edits.
 */
export function createCastTools(broker: Pick<AgentActionBroker, 'request' | 'beginBatch' | 'endBatch'>, configStore: Pick<AgentConfigStore, 'load'>): AgentTools {
  return {
    rules: agentRules,
    // Rules never remove a tool: a run already going keeps its toolset while
    // the user changes rules, and the prompt cache stays valid. A blocked call
    // is refused when it is made.
    definitions: () => buildActionToolDefinitions((id) => !AGENT_WITHHELD_ACTION_IDS.has(id))
      .map(({ name, actionId, description, inputSchema }) => ({ name, description, inputSchema, ...(ACTION_METADATA[actionId].looks && { looks: true }) })),
    idOf: actionIdFromToolName,
    nameOf: (id) => toolNameForAction(id as ActionId),
    decode(id, args) {
      // Withheld actions are never offered; this is for a model that names one anyway.
      if (AGENT_WITHHELD_ACTION_IDS.has(id as ActionId)) throw new Error(`Unknown tool: ${toolNameForAction(id as ActionId)}`);
      return decodeActionParams(id as ActionId, args, { boundary: 'agent-tool', operation: id, path: '' });
    },
    async request({ actionId, ...input }, options) {
      const response = await broker.request({ ...input, actionId: actionId as ActionId }, options);
      if (response.outcome !== 'succeeded') return response;
      const { result, picture } = takePicture(response.result);
      return picture ? { ...response, result, pictures: [picture] } : response;
    },
    beginBatch: (principal) => broker.beginBatch(principal),
    endBatch: (batchId, principal) => broker.endBatch(batchId, principal),
    async describeContext(principal, signal) {
      const actionId = 'project.getOverview';
      // Left out when reading it needs approval: a prompt for something nobody
      // asked for yet would make no sense, and the model can still ask for it.
      if (decideAction(configStore.load(), principal, actionId) !== 'auto') return null;
      const response = await broker.request({ principal, actionId, params: {}, decision: 'auto', batchId: null }, { signal });
      return response.outcome === 'succeeded' ? `Current project:\n${serialiseToolResult(response.result)}` : null;
    },
  };
}
