import crypto from 'node:crypto';
import type { AgentConfig, AgentPermissionDecision, AgentPrincipal, AgentRuleSet } from '@lumacast/agent-model';
import { agentRules } from '@lumacast/protocol';
import { AGENT_WITHHELD_ACTION_IDS, type ActionId } from '@lumacast/commands';

/**
 * Resolves *whether* an agent principal may run an action, ahead of anything
 * running it. What a call shows can make its rule stricter, so callers that
 * have the parameters pass them.
 *
 * Main decides `auto`/`ask`/`deny` from the person's saved rules and never
 * sends a `deny` across the renderer boundary at all. The chat's `ask` is
 * answered in LumaCast's chat; an outside app's `ask` is answered in that app
 * (`apps/cast/main/mcp`), so LumaCast never interrupts a show on its behalf.
 *
 * Callers pass a freshly loaded config for every action, so a rule changed in
 * Settings applies to the next step of a run that is already going.
 */
export function decideAction(config: AgentConfig, principal: AgentPrincipal, actionId: ActionId, params?: unknown): AgentPermissionDecision {
  if (AGENT_WITHHELD_ACTION_IDS.has(actionId)) return 'deny';
  return agentRules.permissionFor(config.permissions, ruleSetFor(principal), actionId, params);
}

export function ruleSetFor(principal: AgentPrincipal): AgentRuleSet {
  return principal.kind === 'in-app' ? 'chat' : 'apps';
}

/** SHA-256, lowercase hex — the exact form stored in `AgentConfig.mcp.keyHash`. */
export function hashMcpToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}
