import type { JsonValue } from './codex-protocol';

/**
 * What keeps Codex to this app's own tools.
 *
 * Codex is made to work on code: by default it can run commands, edit files,
 * search the web and use whatever servers, plugins, hooks and instructions the
 * person has set up for their own work. None of that belongs in a chat that
 * edits a presentation or photos, so everything is switched off here and the person's
 * own configuration files are left as they are.
 *
 * The layers, in the order they apply:
 * 1. These settings remove the tools, so the model is never offered them.
 * 2. The thread has no environment to run anything in (`environments: []`).
 * 3. Approvals are `never` and the sandbox is `read-only`, in an empty folder.
 * 4. `isAllowedItem` ends the reply if anything else is started anyway, which
 *    is what catches a tool that a later version of Codex adds.
 */
const DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'shell_snapshot',
  'hooks',
  'plugins',
  'remote_plugin',
  'plugin_sharing',
  'apps',
  'multi_agent',
  'multi_agent_v2',
  'image_generation',
  'view_image',
  'browser_use',
  'browser_use_external',
  'browser_use_full_cdp_access',
  'computer_use',
  'in_app_browser',
  'in_app_local_automation',
  'goals',
  'skill_search',
  'skill_mcp_dependency_install',
  'tool_suggest',
  'memories',
  'sleep_tool',
  'workspace_dependencies',
  'auth_elicitation',
  'chronicle',
  'standalone_web_search',
  'request_permissions_tool',
  // Without this Codex waits for a connection for as long as it takes.
  'unbounded_connection_retries',
];

/** Quote-free, because on Windows these can pass through a shell. */
const SETTINGS = [
  ...DISABLED_FEATURES.map((feature) => `features.${feature}=false`),
  'web_search=disabled',
  'include_permissions_instructions=false',
  'include_apps_instructions=false',
  'include_collaboration_mode_instructions=false',
  'include_environment_context=false',
  // AGENTS.md files.
  'project_doc_max_bytes=0',
  'skills.include_instructions=false',
  'skills.bundled.enabled=false',
  'notify=[]',
  'agents.enabled=false',
  // Room for the largest tool result the assistant sends.
  'tool_output_token_limit=30000',
];

export const LOCKED_ARGS: readonly string[] = ['app-server', ...SETTINGS.flatMap((setting) => ['-c', setting])];

/** The same in every app. Not `lumacast` or `lumaflux`: a person may have connected Codex to the app themselves under that name. */
export const MCP_SERVER_NAME = 'lumacast_chat';
export const MCP_TOKEN_VARIABLE = 'LUMACAST_CHAT_TOKEN';

/** Turns off every server the person has set up, and adds this app's. */
export function mcpServers(ownServers: readonly string[], endpoint: string): Record<string, JsonValue> {
  return {
    ...Object.fromEntries(ownServers.map((name) => [name, { enabled: false }])),
    [MCP_SERVER_NAME]: {
      url: endpoint,
      bearer_token_env_var: MCP_TOKEN_VARIABLE,
      required: true,
      // The app asks the person itself, by its own rules.
      default_tools_approval_mode: 'approve',
      // A call can wait on a person's answer for as long as they need.
      tool_timeout_sec: 86_400,
      // Offers the tools directly rather than through a scripting tool.
      omit_tools_from: ['code_mode'],
    },
  };
}

const ALLOWED_ITEMS: ReadonlySet<string> = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction', 'functionCallOutput']);

/** Whether something Codex started is part of answering, or a use of this app's own server. */
export function isAllowedItem(item: { type?: unknown; server?: unknown }): boolean {
  // Codex reads a server's resources under its own name. This app's is the only one left.
  if (item.type === 'mcpToolCall') return item.server === MCP_SERVER_NAME || item.server === 'codex';
  return typeof item.type === 'string' && ALLOWED_ITEMS.has(item.type);
}
