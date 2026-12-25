import type { AgentConfig, AgentMcpStatus } from '@lumacast/agent-model';
import { nowIso } from '@lumacast/kernel';
import type { AgentConfigStore } from './agent-config-store';

/** An app calling tools all day needs its last-used time on disk only this often. */
const WRITE_INTERVAL_MS = 60_000;
/** How many apps are remembered; the least recently used one makes room for a new one. */
const MAX_LISTED = 20;

/** Notes in the settings file that an outside app called a tool. `true` when the list changed. */
export function recordAppUse(configStore: Pick<AgentConfigStore, 'load' | 'update'>, name: string): boolean {
  const { apps } = configStore.load().mcp;
  const known = apps.find((app) => app.name === name);
  if (known && Math.abs(Date.now() - Date.parse(known.lastUsedAt)) < WRITE_INTERVAL_MS) return false;
  const others = apps.filter((app) => app.name !== name);
  configStore.update({ mcp: { apps: [{ name, lastUsedAt: nowIso() }, ...others].slice(0, MAX_LISTED) } });
  return true;
}

/** The apps Settings lists: connected ones first, then the ones used last. */
export function listApps(apps: AgentConfig['mcp']['apps'], connected: ReadonlySet<string>): AgentMcpStatus['apps'] {
  return apps
    .map((app) => ({ name: app.name, connected: connected.has(app.name), lastUsedAt: app.lastUsedAt }))
    .sort((a, b) => Number(b.connected) - Number(a.connected) || b.lastUsedAt.localeCompare(a.lastUsedAt));
}
