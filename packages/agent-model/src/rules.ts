import { expectEnum, fail, isRecord, type CodecContext } from '@lumacast/kernel';
import { decodeAgentConfig, type AgentConfig } from './config';
import { AGENT_PERMISSION_DECISIONS, type AgentPermissionDecision, type AgentPermissionRules, type AgentPermissions, type AgentRuleSet } from './permissions';

/** One app's permission rules: its tools, their defaults, and the settings file that stores the changes. */
export interface AgentRules {
  /** Every tool a rule can name. */
  ids: readonly string[];
  defaultPermission(ruleSet: AgentRuleSet, id: string): AgentPermissionDecision;
  permissionFor(permissions: AgentPermissions, ruleSet: AgentRuleSet, id: string): AgentPermissionDecision;
  /** Merges changed rules into a rule set, dropping any that match the default again. */
  apply(ruleSet: AgentRuleSet, current: AgentPermissionRules, changes: AgentPermissionRules): AgentPermissionRules;
  /** Every tool refused, for a settings file that could not be read. */
  blocked(): AgentPermissions;
  /** Unknown ids are dropped, not refused: a rule for a tool that no longer exists changes nothing. */
  decodeRules(value: unknown, context: CodecContext): AgentPermissionRules;
  decodeConfig(value: unknown, context: CodecContext): AgentConfig;
}

export function createAgentRules(ids: readonly string[], defaultPermission: AgentRules['defaultPermission']): AgentRules {
  const known: ReadonlySet<string> = new Set(ids);
  const decodeRules: AgentRules['decodeRules'] = (value, context) => {
    if (!isRecord(value)) fail(context, 'permission rules must be an object');
    const rules: AgentPermissionRules = {};
    for (const [id, decision] of Object.entries(value)) {
      const decoded = expectEnum(decision, context, id, AGENT_PERMISSION_DECISIONS);
      if (known.has(id)) rules[id] = decoded;
    }
    return rules;
  };
  return {
    ids,
    defaultPermission,
    permissionFor: (permissions, ruleSet, id) => permissions[ruleSet][id] ?? defaultPermission(ruleSet, id),
    apply(ruleSet, current, changes) {
      const next = { ...current, ...changes };
      for (const id of Object.keys(next)) {
        if (next[id] === defaultPermission(ruleSet, id)) delete next[id];
      }
      return next;
    },
    blocked() {
      const rules = (): AgentPermissionRules => Object.fromEntries(ids.map((id) => [id, 'deny' as const]));
      return { chat: rules(), apps: rules() };
    },
    decodeRules,
    decodeConfig: (value, context) => decodeAgentConfig(value, context, decodeRules),
  };
}
