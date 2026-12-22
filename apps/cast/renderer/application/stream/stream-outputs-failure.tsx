import { useEffect } from 'react';
import { useOutputChannelsStore } from '../../contexts/output-channels';
import { useActiveStreamOutputs } from './stream-outputs-wanted';

/** Shows outputs fed by Stream as unavailable while Stream cannot run here. */
export function StreamOutputsFailure({ message }: { message: string }) {
  const channels = useActiveStreamOutputs();
  const report = useOutputChannelsStore((state) => state.report);
  useEffect(() => {
    for (const { id } of channels) report(id, { kind: 'unavailable', message });
    return () => { for (const { id } of channels) report(id, null); };
  }, [channels, message, report]);
  return null;
}
