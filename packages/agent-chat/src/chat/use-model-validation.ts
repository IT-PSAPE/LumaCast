import { useEffect, useState } from 'react';
import { useAgentApp } from '../app';
import type { AgentModelValidation, AgentProviderId } from '@lumacast/agent-model';

/** Asks the provider whether it still offers the chat's model, again after each reply (`running`): that is when a model may have refused a picture. `null` until it answers. */
export function useModelValidation(enabled: boolean, provider: AgentProviderId | null, model: string | null, baseUrl: string | null, running: boolean): AgentModelValidation | null {
  const { bridge } = useAgentApp();
  const key = enabled && provider && model ? JSON.stringify([provider, model, baseUrl]) : null;
  const [answer, setAnswer] = useState<{ key: string; validation: AgentModelValidation } | null>(null);

  useEffect(() => {
    if (running || !key || !provider || !model) return undefined;
    let cancelled = false;
    void bridge.agentValidateModel({ provider, model, baseUrl })
      .catch((): AgentModelValidation => 'unknown')
      .then((validation) => { if (!cancelled) setAnswer({ key, validation }); });
    return () => { cancelled = true; };
  }, [bridge, key, provider, model, baseUrl, running]);

  return answer?.key === key ? answer.validation : null;
}
