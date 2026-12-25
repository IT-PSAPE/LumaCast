/** What happens when an agent calls a tool: run it, ask the person first, or refuse. */
export type AgentPermissionDecision = 'auto' | 'ask' | 'deny';

export const AGENT_PERMISSION_DECISIONS: readonly AgentPermissionDecision[] = ['auto', 'ask', 'deny'];

/** Whose rules: the app's own chat, or the apps on this computer that connect over MCP. */
export type AgentRuleSet = 'chat' | 'apps';

export const AGENT_RULE_SETS: readonly AgentRuleSet[] = ['chat', 'apps'];

/**
 * The rules a person has changed, one per tool, by the app's own tool ids. A
 * tool that is missing follows the app's default, so a revised default applies
 * without rewriting anyone's settings. A new tool takes the rule of an area
 * the person changed as a whole (`AgentRules.meetNewTools`).
 */
export type AgentPermissionRules = Partial<Record<string, AgentPermissionDecision>>;

export type AgentPermissions = Record<AgentRuleSet, AgentPermissionRules>;

/** What a tool can do to the person's work; decides its default and how the chat asks. */
export type AgentToolRisk = 'read' | 'write' | 'destructive' | 'broadcast' | 'filesystem';

/**
 * Who is asking. `in-app` is the assistant in this window, scoped to one chat
 * thread; `mcp` is an outside app connected to this app's MCP server,
 * identified by the name it announced.
 */
export type AgentPrincipal =
  | { kind: 'in-app'; threadId: string }
  | { kind: 'mcp'; appName: string };

/** What a person can answer when the assistant asks before a tool runs. */
export type AgentPermissionAnswer = 'allow-once' | 'always-allow' | 'deny';

export interface AgentPermissionPrompt {
  principal: AgentPrincipal;
  /** The app's own id for the tool. */
  actionId: string;
  params: unknown;
  /** Lets main's cancellation close this prompt. */
  requestId: string;
}
