import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AgentSettings } from '@lumacast/photo-model';
import type { startMcp } from './mcp/server';

type McpHandle = Awaited<ReturnType<typeof startMcp>>;

export interface AgentSettingsOptions {
  dataDir: string;
  token: string;
  /** Command line an MCP client runs to reach the stdio bridge. */
  clientConfig: (configPath: string) => string;
  start: (options: { token: string; roots: string[] }) => Promise<McpHandle>;
}

/** The folder's real path; as given while it cannot be reached (an unplugged drive), when it opens nothing; null for a file. */
async function folderAt(root: string): Promise<string | null> {
  const canonical = await realpath(root).catch(() => null);
  if (!canonical) return root;
  return (await stat(canonical)).isDirectory() ? canonical : null;
}

/**
 * Owns the agent (MCP) endpoint lifecycle: whether it runs at all, which
 * folders agents may read, the 0600 connection file holding the live token,
 * and the persisted settings. The endpoint is opt-in: it is off until the
 * user enables it, and settings saved before the toggle existed (which carry
 * no `enabled` flag) stay off.
 * Changes are applied strictly in order so two rapid folder updates cannot
 * interleave their start/stop sequences.
 */
export class AgentSettingsController {
  readonly configPath: string;
  private readonly settingsPath: string;
  private tail: Promise<unknown> = Promise.resolve();
  private mcp: McpHandle | undefined;
  private settings = { enabled: false, roots: [] as string[] };
  private closing = false;

  constructor(private readonly options: AgentSettingsOptions) {
    this.configPath = path.join(options.dataDir, 'mcp-connection.json');
    this.settingsPath = path.join(options.dataDir, 'settings.json');
  }

  state(): AgentSettings {
    return {
      ...this.settings,
      endpoint: this.mcp?.url,
      configPath: this.configPath,
      clientConfig: this.options.clientConfig(this.configPath),
    };
  }

  /** Restores the saved choice. */
  async restore(): Promise<void> {
    const roots: string[] = [];
    let enabled = false;
    try {
      const saved = z
        .object({ enabled: z.boolean().optional(), roots: z.array(z.string()).max(50) })
        .parse(JSON.parse(await readFile(this.settingsPath, 'utf8')));
      enabled = saved.enabled === true;
      for (const root of saved.roots) {
        const folder = await folderAt(root).catch(() => root);
        if (folder) roots.push(folder);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Agent settings could not be restored:', (error as Error).message);
      }
    }
    await this.update(enabled, roots);
  }

  /** Turns the endpoint on or off and sets the folders agents may use. */
  update(enabled: boolean, roots: string[]): Promise<AgentSettings> {
    const update = this.tail.then(async () => {
      if (this.closing) throw new Error('LumaFlux is closing');
      const canonical = await Promise.all(
        roots.map(async (root) => {
          const folder = await folderAt(root);
          if (!folder) throw new Error('Agent roots must be folders');
          return folder;
        }),
      );
      if (!enabled) {
        const previous = this.mcp;
        this.mcp = undefined;
        await previous?.close();
        await unlink(this.configPath).catch(() => {});
        this.settings = { enabled: false, roots: canonical };
        await this.save();
        return this.state();
      }
      // Start the replacement before closing the current endpoint so a failed
      // folder update cannot leave agent access disabled.
      const next = await this.options.start({ token: this.options.token, roots: canonical });
      const temp = `${this.configPath}.tmp`;
      try {
        await mkdir(this.options.dataDir, { recursive: true });
        await writeFile(temp, JSON.stringify({ url: next.url, token: this.options.token }), { mode: 0o600 });
        await rename(temp, this.configPath);
      } catch (error) {
        await next.close();
        await unlink(temp).catch(() => {});
        throw error;
      }
      const previous = this.mcp;
      this.mcp = next;
      this.settings = { enabled: true, roots: canonical };
      await previous?.close();
      await this.save();
      return this.state();
    });
    this.tail = update.catch(() => {});
    return update;
  }

  private async save() {
    await mkdir(this.options.dataDir, { recursive: true });
    const tmp = `${this.settingsPath}.tmp`;
    await writeFile(tmp, JSON.stringify(this.settings), { mode: 0o600 });
    await rename(tmp, this.settingsPath);
  }

  /** Stops accepting changes, drains pending ones, closes the endpoint and removes the token file. */
  async close(): Promise<void> {
    this.closing = true;
    await this.tail;
    await this.mcp?.close();
    this.mcp = undefined;
    await unlink(this.configPath).catch(() => {});
  }
}
