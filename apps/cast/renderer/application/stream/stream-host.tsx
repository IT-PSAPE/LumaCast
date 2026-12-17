import { lazy, Suspense, useState } from 'react';
import { useWorkbench } from '../../contexts/workbench-context';
import { streamSettingsPageFor } from '../../features/stream-settings';
import { StreamBoundary } from './stream-boundary';
import { useStreamOutputsWanted } from './stream-outputs-wanted';
import { StreamPlace, type StreamPlacement } from './stream-place';
import { StreamStartPanel } from './stream-start-panel';

// Everything of the studio sits behind this import, CSS included: LumaCast's first paint carries none of it.
// A lazy component remembers a failed load for good, so Retry makes a fresh one.
const loadStreamRuntime = () => lazy(() => import('./stream-runtime'));

/**
 * Where the Stream mode lives, as a sibling of the screen router inside `<main>`. It renders nothing, and loads
 * nothing, until the operator first opens Stream or a Stream settings page, or turns on an output fed by Stream. From then on the studio stays mounted until
 * quit (it owns the live outputs), drawing the Stream screen while the mode is `stream`, a settings page inside the
 * Settings screen while one is open, and nothing visible otherwise. It never wraps the rest of LumaCast.
 */
export function StreamHost() {
  const { state: { workbenchMode, settingsTab } } = useWorkbench();
  const settingsPage = workbenchMode === 'settings' ? streamSettingsPageFor(settingsTab) : null;
  const placement: StreamPlacement = workbenchMode === 'stream' ? 'screen' : settingsPage !== null ? 'settings' : 'none';

  // Sticky: once wanted, the runtime stays mounted whatever the mode does next.
  const [wanted, setWanted] = useState(false);
  const [StreamRuntime, setStreamRuntime] = useState(loadStreamRuntime);
  const outputsWanted = useStreamOutputsWanted();
  if ((placement !== 'none' || outputsWanted) && !wanted) setWanted(true);
  if (!wanted) return null;

  return (
    <StreamBoundary fallback={(message, reset) => (
      <StreamPlace placement={placement}>
        <StreamStartPanel failure={message} onRetry={() => { setStreamRuntime(loadStreamRuntime); reset(); }} />
      </StreamPlace>
    )}>
      <Suspense fallback={<StreamPlace placement={placement}><StreamStartPanel /></StreamPlace>}>
        <StreamRuntime placement={placement} settingsPage={settingsPage} />
      </Suspense>
    </StreamBoundary>
  );
}
