import { useMemo } from 'react';
import { isStreamInput, useOutputChannelsStore, type OutputChannel } from '../../contexts/output-channels';

// Apart from `stream-outputs.tsx` because the Stream host needs it before it loads the studio.

export function useActiveStreamOutputs(): readonly OutputChannel[] {
  const channels = useOutputChannelsStore((state) => state.channels);
  const activeIds = useOutputChannelsStore((state) => state.activeIds);
  return useMemo(() => channels.filter((channel) => activeIds.has(channel.id) && isStreamInput(channel.input)), [activeIds, channels]);
}

/** True while an output needs Stream's runtime, whatever mode is on screen. */
export function useStreamOutputsWanted(): boolean {
  return useActiveStreamOutputs().length > 0;
}
