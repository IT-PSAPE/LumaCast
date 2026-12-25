import { useEffect, useRef, useState } from 'react';
import type { AgentModelInfo, AgentProviderId } from '@lumacast/agent-model';
import { AGENT_PROVIDERS, agentProviderBaseUrl, inferModelVendor, prettifyModelId } from '@lumacast/agent-model';
import { useAgentApp } from '../app';
import { useAgentChat } from './agent-chat-context';

export interface ModelCatalog {
  models: AgentModelInfo[];
  loading: boolean;
  error: string | null;
}

export function savedModel(id: string): AgentModelInfo {
  return { id, label: prettifyModelId(id), vendor: inferModelVendor(id), isFree: id.endsWith(':free'), supportsTools: true, contextWindow: null, maxOutputTokens: null };
}

// Loads the model catalog of every connected provider, keyed by provider, base
// URL and connection so a changed key, app or endpoint refetches.
// Stale responses (superseded request, or unmount) are dropped via a per-key
// request counter.
export function useModelCatalogs() {
  const { bridge } = useAgentApp();
  const { state } = useAgentChat();
  const [catalogs, setCatalogs] = useState<Record<string, ModelCatalog>>({});
  const requests = useRef(new Map<string, number>());
  const connections = AGENT_PROVIDERS.filter((info) => state.credentialStatuses.some((status) => status.provider === info.id && status.connection !== null));
  const baseUrlFor = (id: AgentProviderId) => (state.config ? agentProviderBaseUrl(state.config, id) : null);
  const catalogKey = (id: AgentProviderId) => {
    const status = state.credentialStatuses.find((candidate) => candidate.provider === id);
    return JSON.stringify([id, baseUrlFor(id), status?.connection, status?.keyHint]);
  };
  const signature = JSON.stringify(connections.map((connection) => ({ provider: connection.id, key: catalogKey(connection.id), baseUrl: baseUrlFor(connection.id) })));

  function loadCatalog(id: AgentProviderId, key: string, baseUrl: string | null, refresh = false) {
    const request = (requests.current.get(key) ?? 0) + 1;
    requests.current.set(key, request);
    setCatalogs((current) => ({ ...current, [key]: { models: current[key]?.models ?? [], loading: true, error: null } }));
    void bridge.agentListModels({ provider: id, baseUrl, ...(refresh ? { refresh: true } : {}) }).then((models) => {
      if (requests.current.get(key) === request) setCatalogs((current) => ({ ...current, [key]: { models, loading: false, error: null } }));
    }).catch((error) => {
      if (requests.current.get(key) === request) setCatalogs((current) => ({ ...current, [key]: { models: current[key]?.models ?? [], loading: false, error: error instanceof Error ? error.message : String(error) } }));
    });
  }

  useEffect(() => {
    const specs = JSON.parse(signature) as { provider: AgentProviderId; key: string; baseUrl: string | null }[];
    const pendingRequests = requests.current;
    for (const spec of specs) loadCatalog(spec.provider, spec.key, spec.baseUrl);
    return () => { for (const spec of specs) pendingRequests.set(spec.key, (pendingRequests.get(spec.key) ?? 0) + 1); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return { catalogs, connections, catalogKey, baseUrlFor, loadCatalog };
}
