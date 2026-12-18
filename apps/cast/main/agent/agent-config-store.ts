import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, AgentConfigUpdate } from '@lumacast/protocol';
import { agentProviderBaseUrl, CodecError, createDefaultAgentConfig, decodeAgentConfig, matrixForTier, type CodecContext } from '@lumacast/protocol';

const CONFIG_FILE = 'agent-config.json';

function disabledConfig(): AgentConfig {
  const config = createDefaultAgentConfig();
  config.inApp.matrix = matrixForTier('off');
  return config;
}

function agentConfigContext(operation: string): CodecContext {
  return { boundary: 'agent-config', operation, path: '' };
}

/**
 * Persists the LLM agent's provider/model selection, custom instructions,
 * and permission grants to `<userData>/agent-config.json`. Lives in
 * `apps/cast/main` (not `@lumacast/protocol` or another headless package) because
 * it touches Node's `fs` directly — the same split `NdiConfigStore`
 * (`packages/engine/src/ndi-config-store.ts`) uses for its own persisted
 * preferences file.
 *
 * Unlike `NdiConfigStore`'s per-field healing (its file is compatibility-
 * tolerant operator preferences), a corrupt or invalid agent-config file is
 * not healed field by field: this file also carries permission grants, so a
 * partially-trusted merge could silently resurrect a stale grant. Instead a
 * failed decode disables the assistant and preserves the bad file as
 * `<file>.bak`. First-run settings would grant unrestricted access.
 */
export class AgentConfigStore {
  private readonly filePath: string;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, CONFIG_FILE);
  }

  load(): AgentConfig {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return createDefaultAgentConfig();
      return disabledConfig();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (error) {
      console.warn('[AgentConfigStore] Config file is not valid JSON, disabling assistant:', error);
      this.backupBadFile(raw);
      return disabledConfig();
    }

    try {
      return decodeAgentConfig(parsed, agentConfigContext('load'));
    } catch (error) {
      if (error instanceof CodecError) {
        console.warn('[AgentConfigStore] Invalid config file, disabling assistant:', error.message);
      } else {
        console.warn('[AgentConfigStore] Invalid config file, disabling assistant:', error);
      }
      this.backupBadFile(raw);
      return disabledConfig();
    }
  }

  save(config: AgentConfig): void {
    this.ensureDir();
    const tempPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(config, null, 2), 'utf-8');
    fs.renameSync(tempPath, this.filePath);
  }

  update(patch: AgentConfigUpdate): AgentConfig {
    const current = this.load();
    const providerBaseUrls = { ...current.providerBaseUrls };
    if (current.provider && current.baseUrl && providerBaseUrls[current.provider] === undefined) {
      providerBaseUrls[current.provider] = current.baseUrl;
    }
    Object.assign(providerBaseUrls, patch.providerBaseUrls);
    const provider = patch.provider === undefined ? current.provider : patch.provider;
    if (patch.baseUrl !== undefined && provider) providerBaseUrls[provider] = patch.baseUrl;
    const next: AgentConfig = {
      ...current,
      ...patch,
      version: 1,
      providerBaseUrls,
      mcp: { ...current.mcp, ...patch.mcp },
    };
    if (patch.baseUrl === undefined && provider && (patch.provider !== undefined || patch.providerBaseUrls !== undefined)) {
      next.baseUrl = agentProviderBaseUrl({ ...next, baseUrl: provider === current.provider ? current.baseUrl : null }, provider);
    }
    this.save(next);
    return next;
  }

  private ensureDir(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  /** Best-effort: preserves the bad file's exact contents at `<file>.bak` so it stays inspectable after being discarded. */
  private backupBadFile(raw: string): void {
    try {
      fs.writeFileSync(`${this.filePath}.bak`, raw, 'utf-8');
    } catch (error) {
      console.warn('[AgentConfigStore] Failed to back up invalid config file:', error);
    }
  }
}
