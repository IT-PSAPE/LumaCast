import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AgentSettings } from '@lumacast/photo-model';
import type { Commands } from '@lumacast/photo-library';
import type { startMcp } from './mcp/server';

type McpHandle = Awaited<ReturnType<typeof startMcp>>;

export interface AgentSettingsOptions {
  dataDir: string;
  token: string;
  commands: Commands;
  /** Command line an MCP client runs to reach the stdio bridge. */
  clientConfig: (configPath: string) => string;
  start: (commands: Commands, options: { token: string; roots: string[] }) => Promise<McpHandle>;
}

/**
 * Owns the agent (MCP) endpoint lifecycle: which folders agents may read, the
 * 0600 connection file holding the live token, and the persisted settings.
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

  /** Restores saved roots; a removed or unmounted folder simply grants no access. */
  async restore(): Promise<void> {
    const roots: string[] = [];
    try {
      const saved = z
        .object({ roots: z.array(z.string()).max(50) })
        .parse(JSON.parse(await readFile(this.settingsPath, 'utf8')));
      for (const root of saved.roots) {
        try {
          const canonical = await realpath(root);
          if ((await stat(canonical)).isDirectory()) roots.push(canonical);
        } catch {
          /* Unavailable roots grant no access. */
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Agent settings could not be restored:', (error as Error).message);
      }
    }
    await this.configure(roots);
  }

  configure(roots: string[]): Promise<AgentSettings> {
    const update = this.tail.then(async () => {
      if (this.closing) throw new Error('Lumaflux is shutting down');
      const canonical = await Promise.all(
        roots.map(async (root) => {
          const resolved = await realpath(root);
          if (!(await stat(resolved)).isDirectory()) throw new Error('Agent roots must be folders');
          return resolved;
        }),
      );
      // Start the replacement before closing the current endpoint so a failed
      // folder update cannot leave agent access disabled.
      const next = await this.options.start(this.options.commands, { token: this.options.token, roots: canonical });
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
      const tmp = `${this.settingsPath}.tmp`;
      await writeFile(tmp, JSON.stringify(this.settings), { mode: 0o600 });
      await rename(tmp, this.settingsPath);
      return this.state();
    });
    this.tail = update.catch(() => {});
    return update;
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
