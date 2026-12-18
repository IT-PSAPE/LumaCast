import { NDI_OUTPUT_ORDER } from '@lumacast/protocol';
import type { NdiServiceLike } from '@lumacast/engine';

/** Operator loss must clear advertised enabled state after input leases drain. */
export async function stopWorkbenchNdi(gpu: { stop(): Promise<void> } | null, service: NdiServiceLike | null): Promise<void> {
  const errors: unknown[] = [];
  try {
    await gpu?.stop();
  } catch (error) {
    errors.push(error);
  }
  if (service) {
    const state = service.getOutputState();
    for (const name of NDI_OUTPUT_ORDER) {
      if (!state[name]) continue;
      try { service.setOutputEnabled(name, false); }
      catch (error) { errors.push(error); }
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Failed to stop NDI outputs');
}
