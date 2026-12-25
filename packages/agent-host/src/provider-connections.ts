import type {
  AgentCredentialStatus,
  AgentListModelsInput,
  AgentModelInfo,
  AgentModelValidation,
  AgentProviderId,
  AgentSetCredentialResult,
  AgentValidateModelInput,
} from '@lumacast/agent-model';
import { AGENT_PROVIDERS, agentProviderBaseUrl } from '@lumacast/agent-model';
import { registerSecretForRedaction } from '@lumacast/desktop';
import type { AgentConfigStore } from './agent-config-store';
import type { AgentCredentialStore } from './credential-store';
import { defaultModel } from './default-model';
import type { ModelCatalogCache } from './model-catalog-cache';
import type { ProviderApp } from './provider-apps/types';
import { createProviderAdapter } from './providers';
import { ProviderError } from './providers/types';
import { seesPictures, withPictureKnowledge } from './text-only-models';

/** Someone is looking at a dialog while a key is checked. */
const KEY_CHECK_TIMEOUT_MS = 15_000;
/** OpenRouter lists its models to anyone, so its list says nothing about a key. */
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/** What a chat runs on. */
export type ProviderConnection = { kind: 'app'; app: ProviderApp } | { kind: 'key'; apiKey: string };

export interface ProviderConnectionsDeps {
  /** The app's name, for what it tells a person. */
  appName: string;
  configStore: Pick<AgentConfigStore, 'load' | 'update'>;
  credentialStore: AgentCredentialStore;
  catalogs: ModelCatalogCache;
  apps: readonly ProviderApp[];
  createAdapter?: typeof createProviderAdapter;
  fetch?: typeof fetch;
  keyCheckTimeoutMs?: number;
}

type KeyCheck = { ok: true; models: AgentModelInfo[] | null } | { ok: false; reason: 'rejected' | 'unreachable'; message: string };

function labelOf(provider: AgentProviderId): string {
  return AGENT_PROVIDERS.find((entry) => entry.id === provider)?.label ?? provider;
}

/**
 * How each provider is connected: through its own app on this computer, or
 * with a stored key. The one place that decides between them, so Settings,
 * the model picker and a run never disagree.
 */
export class ProviderConnections {
  private readonly createAdapter: typeof createProviderAdapter;
  private readonly fetcher: typeof fetch;

  constructor(private readonly deps: ProviderConnectionsDeps) {
    this.createAdapter = deps.createAdapter ?? createProviderAdapter;
    this.fetcher = deps.fetch ?? ((...args) => globalThis.fetch(...args));
  }

  /** `refresh` looks at the apps again, for a person who may have just installed or signed in to one. */
  async statuses(refresh = false): Promise<AgentCredentialStatus[]> {
    const { providerApps } = this.deps.configStore.load();
    return Promise.all(this.deps.credentialStore.status().map(async (key): Promise<AgentCredentialStatus> => {
      const app = (await this.appFor(key.provider)?.status(refresh)) ?? null;
      const usesApp = app?.signedIn === true && providerApps.includes(key.provider);
      return { ...key, connection: usesApp ? 'app' : key.hasKey ? 'key' : null, app };
    }));
  }

  async resolve(provider: AgentProviderId): Promise<ProviderConnection | null> {
    const app = await this.connectedApp(provider);
    if (app) return { kind: 'app', app };
    // Read through `getKey` rather than caching: that call is also what
    // registers the key with the log redactor.
    const apiKey = this.deps.credentialStore.getKey(provider);
    return apiKey ? { kind: 'key', apiKey } : null;
  }

  /** Whether a model can look at pictures, or `null` when its catalog doesn't say. Never asks the provider for a catalog. */
  async takesPictures(provider: AgentProviderId, model: string): Promise<boolean | null> {
    const app = await this.connectedApp(provider);
    const models = app ? await app.listModels().catch(() => []) : this.deps.catalogs.peek(provider, this.baseUrl(provider));
    return seesPictures(provider, models.find((entry) => entry.id === model) ?? { id: model });
  }

  /** What using a connection showed about it. A refused key is remembered until it works again or is replaced. */
  report(provider: AgentProviderId, connection: ProviderConnection, outcome: 'worked' | 'refused'): void {
    try {
      if (connection.kind === 'key') this.deps.credentialStore.setKeyRejected(provider, connection.apiKey, outcome === 'refused');
      else if (outcome === 'refused') void connection.app.status(true);
    } catch (error) {
      console.warn('[ProviderConnections] Could not record how a connection went:', error);
    }
  }

  /** Saves a key only once its provider has accepted it. Until then the previous key keeps working. */
  async setKey(provider: AgentProviderId, input: string): Promise<AgentSetCredentialResult> {
    // A key copied with a line break would break the request header. An
    // all-blank one is kept: some local servers want any key at all.
    const apiKey = input.trim() || input;
    registerSecretForRedaction(apiKey);
    const check = await this.checkKey(provider, apiKey);
    if (!check.ok) return check;

    this.deps.credentialStore.setKey(provider, apiKey);
    this.deps.catalogs.invalidate(provider);
    if (check.models) await this.deps.catalogs.list(provider, this.baseUrl(provider), async () => check.models ?? []);
    await this.chooseModel(provider, false);
    return { ok: true, statuses: await this.statuses() };
  }

  async deleteKey(provider: AgentProviderId): Promise<AgentCredentialStatus[]> {
    this.deps.credentialStore.deleteKey(provider);
    this.deps.catalogs.invalidate(provider);
    return this.statuses();
  }

  async useApp(provider: AgentProviderId, use: boolean): Promise<AgentCredentialStatus[]> {
    const app = this.requireApp(provider);
    if (use) {
      const status = await app.status(true);
      if (!status) throw new Error(`${labelOf(provider)}’s app isn’t installed on this computer.`);
      if (!status.signedIn) throw new Error(`Sign in to ${status.name} first.`);
    }
    this.setUsesApp(provider, use);
    await this.chooseModel(provider, true);
    return this.statuses();
  }

  /** Signing in from here is choosing the app, so a finished sign-in also connects it. */
  async signInApp(provider: AgentProviderId): Promise<AgentCredentialStatus[]> {
    const app = this.requireApp(provider);
    await app.signIn();
    if ((await app.status(true))?.signedIn) {
      this.setUsesApp(provider, true);
      await this.chooseModel(provider, true);
    }
    return this.statuses();
  }

  async listModels({ provider, baseUrl, refresh = false }: AgentListModelsInput): Promise<AgentModelInfo[]> {
    const app = await this.connectedApp(provider);
    if (app) return withPictureKnowledge(provider, await app.listModels(refresh));

    const apiKey = this.requireKey(provider);
    const endpoint = baseUrl === undefined ? this.baseUrl(provider) : baseUrl;
    return withPictureKnowledge(provider, await this.deps.catalogs.list(provider, endpoint, () => this.loadModels(provider, apiKey, endpoint), refresh));
  }

  async validateModel({ provider, model, baseUrl }: AgentValidateModelInput): Promise<AgentModelValidation> {
    const app = await this.connectedApp(provider);
    if (app) {
      try {
        return (await app.listModels()).some((entry) => entry.id === model) ? 'valid' : 'not-found';
      } catch {
        return 'unknown';
      }
    }
    const apiKey = this.requireKey(provider);
    const endpoint = baseUrl === undefined ? this.baseUrl(provider) : baseUrl;
    if (provider === 'openrouter') {
      return this.deps.catalogs.validate(provider, endpoint, model, () => this.loadModels(provider, apiKey, endpoint));
    }
    return this.createAdapter(provider, { apiKey, baseUrl: endpoint, appName: this.deps.appName }).validateModel(model);
  }

  /** Ends every process a provider's app is running. */
  dispose(): void {
    for (const app of this.deps.apps) app.dispose();
  }

  // --- Apps ----------------------------------------------------------------

  private appFor(provider: AgentProviderId): ProviderApp | undefined {
    return this.deps.apps.find((app) => app.provider === provider);
  }

  private requireApp(provider: AgentProviderId): ProviderApp {
    const app = this.appFor(provider);
    if (!app) throw new Error(`${labelOf(provider)} has no app ${this.deps.appName} can use.`);
    return app;
  }

  private async connectedApp(provider: AgentProviderId): Promise<ProviderApp | null> {
    const app = this.appFor(provider);
    if (!app || !this.deps.configStore.load().providerApps.includes(provider)) return null;
    return (await app.status())?.signedIn ? app : null;
  }

  private setUsesApp(provider: AgentProviderId, use: boolean): void {
    const others = this.deps.configStore.load().providerApps.filter((id) => id !== provider);
    this.deps.configStore.update({ providerApps: use ? [...others, provider] : others });
  }

  // --- Keys ----------------------------------------------------------------

  private baseUrl(provider: AgentProviderId): string | null {
    return agentProviderBaseUrl(this.deps.configStore.load(), provider);
  }

  private requireKey(provider: AgentProviderId): string {
    const apiKey = this.deps.credentialStore.getKey(provider);
    if (!apiKey) throw new Error(`No API key is stored for ${provider}.`);
    return apiKey;
  }

  private async loadModels(provider: AgentProviderId, apiKey: string, baseUrl: string | null): Promise<AgentModelInfo[]> {
    const connection: ProviderConnection = { kind: 'key', apiKey };
    try {
      const models = await this.createAdapter(provider, { apiKey, baseUrl, appName: this.deps.appName }).listModels();
      if (provider !== 'openrouter') this.report(provider, connection, 'worked');
      return models;
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'auth') this.report(provider, connection, 'refused');
      throw error;
    }
  }

  private async checkKey(provider: AgentProviderId, apiKey: string): Promise<KeyCheck> {
    const label = labelOf(provider);
    const rejected: KeyCheck = { ok: false, reason: 'rejected', message: `${label} didn’t accept this key.` };
    const unreachable: KeyCheck = { ok: false, reason: 'unreachable', message: `${this.deps.appName} couldn’t reach ${label}. Check your connection and try again.` };
    // Characters no key has can't be sent in a header, and would look like a lost connection.
    if (/[^\x20-\x7e]/.test(apiKey)) return rejected;

    const signal = AbortSignal.timeout(this.deps.keyCheckTimeoutMs ?? KEY_CHECK_TIMEOUT_MS);
    try {
      if (provider === 'openrouter' || provider === 'openai-compatible') {
        // A self-hosted server may answer with a list we can't read
        // and still work, so any success will do.
        const baseUrl = this.baseUrl(provider);
        if (provider === 'openai-compatible' && !baseUrl) return { ok: false, reason: 'unreachable', message: 'Add the server’s address first.' };
        const url = provider === 'openrouter' ? OPENROUTER_KEY_URL : `${baseUrl?.replace(/\/+$/, '')}/models`;
        const response = await this.fetcher(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal });
        await response.body?.cancel();
        if (response.ok) return { ok: true, models: null };
        if (response.status === 401 || (response.status === 403 && provider !== 'openrouter')) return rejected;
        if (response.status === 404) return { ok: false, reason: 'unreachable', message: `${this.deps.appName} couldn’t find an API at this address. Check the address and try again.` };
        return unreachable;
      }
      return { ok: true, models: await this.createAdapter(provider, { apiKey, baseUrl: this.baseUrl(provider), appName: this.deps.appName }).listModels(signal) };
    } catch (error) {
      return error instanceof ProviderError && error.code === 'auth' ? rejected : unreachable;
    }
  }

  // --- The model to use ------------------------------------------------------

  /**
   * Gives chats a model when a connection changes: when none is chosen, when
   * the chosen provider is no longer connected, or when this provider switched
   * between its app and a key and the new one doesn't have the chosen model.
   * Otherwise the choice stands.
   */
  private async chooseModel(provider: AgentProviderId, switched: boolean): Promise<void> {
    try {
      const connection = (await this.statuses()).find((status) => status.provider === provider)?.connection;
      if (!connection) return;
      const { provider: chosen, model } = this.deps.configStore.load();
      const isChosen = chosen === provider && model !== null;
      if (isChosen && !switched) return;
      if (chosen !== null && model !== null && !isChosen && (await this.isConnected(chosen))) return;

      const models = await this.listModels({ provider });
      if (isChosen && models.some((entry) => entry.id === model)) return;
      const next = connection === 'app' ? models.find((entry) => entry.supportsPictures !== false)?.id ?? null : defaultModel(provider, models);
      if (next) this.deps.configStore.update({ provider, model: next });
    } catch (error) {
      // The connection itself is fine; the person can still pick a model.
      console.warn('[ProviderConnections] Could not choose a model:', error);
    }
  }

  private async isConnected(provider: AgentProviderId): Promise<boolean> {
    return (await this.statuses()).some((status) => status.provider === provider && status.connection !== null);
  }
}
