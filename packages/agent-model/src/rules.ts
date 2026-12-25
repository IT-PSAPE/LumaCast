import { expectEnum, fail, isRecord, type CodecContext } from '@lumacast/kernel';
import { decodeAgentConfig, type AgentConfig } from './config';
import { AGENT_PERMISSION_DECISIONS, AGENT_RULE_SETS, type AgentPermissionDecision, type AgentPermissionRules, type AgentPermissions, type AgentRuleSet } from './permissions';

/** One app's permission rules: its tools, their defaults, and the settings file that stores the changes. */
export interface AgentRules {
  /** Every tool a rule can name. */
  ids: readonly string[];
  defaultPermission(ruleSet: AgentRuleSet, id: string): AgentPermissionDecision;
  /** With `params`, the decision for that call: the strictest of the rules it follows. */
  permissionFor(permissions: AgentPermissions, ruleSet: AgentRuleSet, id: string, params?: unknown): AgentPermissionDecision;
  /** What "Always Allow" changes: every rule that makes this call ask, or the next one would ask again. */
  alwaysAllow(permissions: AgentPermissions, ruleSet: AgentRuleSet, id: string, params: unknown): AgentPermissionRules;
  /** Gives each tool the settings have never seen the rule a person set for its whole area. The same config when there is none. */
  meetNewTools(config: AgentConfig): AgentConfig;
  /** Merges changed rules into a rule set, dropping any that match the default again. */
  apply(ruleSet: AgentRuleSet, current: AgentPermissionRules, changes: AgentPermissionRules): AgentPermissionRules;
  /** Every tool refused, for a settings file that could not be read. */
  blocked(): AgentPermissions;
  /** Unknown ids are dropped, not refused: a rule for a tool that no longer exists changes nothing. */
  decodeRules(value: unknown, context: CodecContext): AgentPermissionRules;
  decodeConfig(value: unknown, context: CodecContext): AgentConfig;
}

interface AgentRuleFacts {
  /** The group Settings shows a tool in. */
  areaOf(id: string): string;
  /** Tools newer than the settings files that do not list what they have seen. Never add to it: later files do. */
  newToOldFiles: readonly string[];
  /** Other tools whose rules a call follows too, because it shows the same things. */
  alsoFollows?(id: string, params: unknown): readonly string[];
}

const STRICTNESS: Readonly<Record<AgentPermissionDecision, number>> = { auto: 0, ask: 1, deny: 2 };
const strictest = (decisions: AgentPermissionDecision[]): AgentPermissionDecision => decisions.reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a));

export function createAgentRules(ids: readonly string[], defaultPermission: AgentRules['defaultPermission'], { areaOf, newToOldFiles, alsoFollows }: AgentRuleFacts): AgentRules {
  const known: ReadonlySet<string> = new Set(ids);
  const ruleFor = (permissions: AgentPermissions, ruleSet: AgentRuleSet, id: string) => permissions[ruleSet][id] ?? defaultPermission(ruleSet, id);
  const followed = (id: string, params: unknown) => [id, ...(params === undefined ? [] : alsoFollows?.(id, params) ?? [])];

  /** What a person chose for all of these. `null` when they differ or nobody changed one. */
  function chosenForAll(permissions: AgentPermissions, ruleSet: AgentRuleSet, tools: readonly string[]): AgentPermissionDecision | null {
    const [first, ...others] = tools.map((id) => ruleFor(permissions, ruleSet, id));
    if (first === undefined || others.some((decision) => decision !== first)) return null;
    return tools.some((id) => permissions[ruleSet][id] !== undefined) ? first : null;
  }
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
    permissionFor: (permissions, ruleSet, id, params) => strictest(followed(id, params).map((one) => ruleFor(permissions, ruleSet, one))),
    alwaysAllow: (permissions, ruleSet, id, params) =>
      Object.fromEntries(followed(id, params).filter((one) => ruleFor(permissions, ruleSet, one) === 'ask').map((one) => [one, 'auto' as const])),
    meetNewTools(config) {
      const seen = new Set(config.seenTools ?? ids.filter((id) => !newToOldFiles.includes(id)));
      const added = ids.filter((id) => !seen.has(id));
      if (config.seenTools && added.length === 0) return config;
      const met = ids.filter((id) => seen.has(id));
      const permissions = { ...config.permissions };
      for (const ruleSet of AGENT_RULE_SETS) {
        const rules = { ...permissions[ruleSet] };
        for (const id of added) {
          const area = met.filter((one) => areaOf(one) === areaOf(id));
          const chosen = chosenForAll(config.permissions, ruleSet, area.length > 0 ? area : met);
          if (chosen && STRICTNESS[chosen] > STRICTNESS[ruleFor(config.permissions, ruleSet, id)]) rules[id] = chosen;
        }
        permissions[ruleSet] = rules;
      }
      return { ...config, permissions, seenTools: [...ids] };
    },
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
