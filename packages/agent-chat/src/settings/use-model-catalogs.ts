import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { agentProviderBaseUrl, type AgentConfig, type AgentCredentialStatus, type AgentModelInfo, type AgentProviderId } from '@lumacast/agent-model';
import { useAgentApp } from '../app';
import { PROVIDER_COPY } from './provider-copy';

export interface ModelCatalog {
  provider: AgentProviderId;
  name: string;
  models: AgentModelInfo[];
  state: 'loading' | 'ready' | 'failed';
}

type LoadedCatalog = Pick<ModelCatalog, 'models' | 'state'>;
const LOADING: LoadedCatalog = { models: [], state: 'loading' };

function byLabel(a: AgentModelInfo, b: AgentModelInfo): number {
  return a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true });
}

/** The models of every connected provider that can look at pictures, loaded again when a connection changes. */
export function useModelCatalogs(config: AgentConfig, statuses: AgentCredentialStatus[]) {
  const { bridge } = useAgentApp();
  const [loaded, setLoaded] = useState<Record<string, LoadedCatalog>>({});
  const requested = useRef(new Set<string>());

  const connections = useMemo(() => PROVIDER_COPY.flatMap(({ id, name }) => {
    const status = statuses.find((entry) => entry.provider === id);
    if (!status?.connection || (status.connection === 'key' && status.keyRejected)) return [];
    return [{ provider: id, name, key: JSON.stringify([id, status.connection, status.keyHint, agentProviderBaseUrl(config, id)]) }];
  }), [config, statuses]);

  const loadCatalog = useCallback(async (provider: AgentProviderId, key: string, refresh: boolean) => {
    setLoaded((current) => ({ ...current, [key]: LOADING }));
    let next: LoadedCatalog;
    try {
      const models = await bridge.agentListModels({ provider, ...(refresh ? { refresh: true } : {}) });
      next = { models: models.filter((model) => model.supportsPictures !== false).sort(byLabel), state: 'ready' };
    } catch {
      next = { models: [], state: 'failed' };
    }
    setLoaded((current) => ({ ...current, [key]: next }));
  }, [bridge]);

  useEffect(() => {
    // A provider connected again starts over, even with the key it had before.
    const keys = new Set(connections.map(({ key }) => key));
    for (const key of requested.current) if (!keys.has(key)) requested.current.delete(key);
    for (const { provider, key } of connections) {
      if (requested.current.has(key)) continue;
      requested.current.add(key);
      void loadCatalog(provider, key, false);
    }
  }, [connections, loadCatalog]);

  const catalogs = useMemo<ModelCatalog[]>(
    () => connections.map(({ provider, name, key }) => ({ provider, name, ...(loaded[key] ?? LOADING) })),
    [connections, loaded],
  );

  function retry(provider: AgentProviderId) {
    const connection = connections.find((entry) => entry.provider === provider);
    if (connection) void loadCatalog(provider, connection.key, true);
  }

  return { catalogs, retry };
}
