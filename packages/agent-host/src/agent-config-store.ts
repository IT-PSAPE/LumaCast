import fs from 'node:fs';
import path from 'node:path';
import { agentProviderBaseUrl, createDefaultAgentConfig, type AgentConfig, type AgentConfigUpdate, type AgentPermissionRules, type AgentRules, type AgentRuleSet } from '@lumacast/agent-model';
import { CodecError, type CodecContext } from '@lumacast/kernel';

const CONFIG_FILE = 'agent-config.json';

function agentConfigContext(operation: string): CodecContext {
  return { boundary: 'agent-config', operation, path: '' };
}

/**
 * Persists the LLM agent's provider/model selection, custom instructions,
 * and permission rules to `<userData>/agent-config.json`.
 *
 * A corrupt or invalid file is not healed field by field: it also carries
 * permission rules, so a
 * partially-trusted merge could silently resurrect a stale one. Instead a
 * failed decode disables the assistant and preserves the bad file as
 * `<file>.bak`. First-run settings would let it edit without asking.
 */
export class AgentConfigStore {
  private readonly filePath: string;

  constructor(userDataPath: string, private readonly rules: AgentRules) {
    this.filePath = path.join(userDataPath, CONFIG_FILE);
  }

  load(): AgentConfig {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return createDefaultAgentConfig();
      return this.disabledConfig();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (error) {
      console.warn('[AgentConfigStore] Config file is not valid JSON, disabling assistant:', error);
      this.backupBadFile(raw);
      return this.disabledConfig();
    }

    let config: AgentConfig;
    try {
      config = this.rules.decodeConfig(parsed, agentConfigContext('load'));
    } catch (error) {
      if (error instanceof CodecError) {
        console.warn('[AgentConfigStore] Invalid config file, disabling assistant:', error.message);
      } else {
        console.warn('[AgentConfigStore] Invalid config file, disabling assistant:', error);
      }
      this.backupBadFile(raw);
      return this.disabledConfig();
    }

    // Once after an update that brings tools: from then on the file lists them.
    const met = this.rules.meetNewTools(config);
    if (met !== config) {
      try { this.save(met); }
      catch (error) { console.warn('[AgentConfigStore] Could not save the rules for new tools:', error); }
    }
    return met;
  }

  save(config: AgentConfig): void {
    this.ensureDir();
    const tempPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify({ ...config, seenTools: this.rules.ids }, null, 2), 'utf-8');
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
      version: 2,
      providerBaseUrls,
      mcp: { ...current.mcp, ...patch.mcp },
    };
    if (patch.baseUrl === undefined && provider && (patch.provider !== undefined || patch.providerBaseUrls !== undefined)) {
      next.baseUrl = agentProviderBaseUrl({ ...next, baseUrl: provider === current.provider ? current.baseUrl : null }, provider);
    }
    this.save(next);
    return next;
  }

  /** Changes some of one rule set's rules. "Always Allow" and Settings both save through here. */
  setPermissions(ruleSet: AgentRuleSet, rules: AgentPermissionRules): AgentConfig {
    const { permissions } = this.load();
    return this.update({ permissions: { ...permissions, [ruleSet]: this.rules.apply(ruleSet, permissions[ruleSet], rules) } });
  }

  private disabledConfig(): AgentConfig {
    return { ...createDefaultAgentConfig(), permissions: this.rules.blocked() };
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
