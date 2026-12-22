import { useEffect, useState } from 'react';
import type { AgentModelValidation, AgentProviderId } from '@lumacast/protocol';
import { castApi } from '@renderer/runtime/cast-gateway';

/** Asks the provider whether it still offers the chat's model. `null` until it answers. */
export function useModelValidation(enabled: boolean, provider: AgentProviderId | null, model: string | null, baseUrl: string | null): AgentModelValidation | null {
  const key = enabled && provider && model ? JSON.stringify([provider, model, baseUrl]) : null;
  const [answer, setAnswer] = useState<{ key: string; validation: AgentModelValidation } | null>(null);

  useEffect(() => {
    if (!key || !provider || !model) return undefined;
    let cancelled = false;
    void castApi.agentValidateModel({ provider, model, baseUrl })
      .catch((): AgentModelValidation => 'unknown')
      .then((validation) => { if (!cancelled) setAnswer({ key, validation }); });
    return () => { cancelled = true; };
  }, [key, provider, model, baseUrl]);

  return answer?.key === key ? answer.validation : null;
}
