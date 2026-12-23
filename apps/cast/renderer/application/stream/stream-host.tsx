import { Suspense, useEffect, useState } from 'react';
import { isSessionHost, ownsSessionRole, type SessionState } from '@lumacast/protocol';
import { followsHost, useSessionStore } from '../../contexts/session/session-store';
import { useSessionStream } from '../../contexts/session/session-stream';
import { registerStudioStarter } from '../../contexts/stream-control';
import { useWorkbench } from '../../contexts/workbench-context';
import { streamSettingsPageFor } from '../../features/stream-settings';
import { castApi } from '../../runtime/cast-gateway';
import { loadStreamShortcuts, useNativeShortcuts } from '../../runtime/native-shortcuts';
import { lazyAhead } from '../../utils/lazy-ahead';
import type { StreamSettingsPageId } from '@lumacast/stream-studio';
import { RemoteStreamHost } from './remote-stream-host';
import { useSessionStreamEvents } from './session-stream-events';
import { createStreamShortcutRelay } from './stream-shortcut-relay';
import { StreamBoundary } from './stream-boundary';
import { useStreamOutputsWanted } from './stream-outputs-wanted';
import { StreamPlace, type StreamPlacement } from './stream-place';
import { StreamStartPanel } from './stream-start-panel';

// Everything of the studio sits behind this import, CSS included: LumaCast's first paint carries none of it.
// A lazy component remembers a failed load for good, so Retry makes a fresh one.
const loadStreamRuntime = () => lazyAhead(() => import('./stream-runtime').then((module) => module.default));
const FirstStreamRuntime = loadStreamRuntime();

/** Another operator needs the studio of this host: they opened its Stream page, or they hold the role. */
const wantedByPeer = (session: SessionState, watched: boolean): boolean => (
  isSessionHost(session) && (watched || !ownsSessionRole(session, 'stream'))
);

/**
 * Where the Stream mode lives, as a sibling of the screen router inside `<main>`. It renders nothing, and runs
 * nothing but shortcut metadata, until the operator invokes a Stream shortcut, first opens Stream or a Stream settings page, or turns on an output fed by Stream, or an automation or another operator in a session this machine hosts needs it. From then on the studio stays mounted until
 * quit (it owns the live outputs), drawing the Stream screen while the mode is `stream`, a settings page inside the
 * Settings screen while one is open, and nothing visible otherwise. It never wraps the rest of LumaCast. In a session run
 * by another machine there is no studio here at all, only that host's, seen from afar.
 */
export function StreamHost() {
  const { state: { workbenchMode, settingsTab } } = useWorkbench();
  const settingsPage = workbenchMode === 'settings' ? streamSettingsPageFor(settingsTab) : null;
  const placement: StreamPlacement = workbenchMode === 'stream' ? 'screen' : settingsPage !== null ? 'settings' : 'none';
  useSessionStreamEvents();
  // Not while a host takes its live state down before clearing: its studio stays.
  const remote = useSessionStore(({ session }) => followsHost({ session, clearing: false }));
  // A reloaded window may turn out to be following a host, which must not take the system-wide shortcuts again.
  const resolved = useSessionStore((state) => state.resolved);
  if (!resolved) return null;
  return remote ? <RemoteStreamHost placement={placement} /> : <LocalStreamHost placement={placement} settingsPage={settingsPage} />;
}

function LocalStreamHost({ placement, settingsPage }: { placement: StreamPlacement; settingsPage: StreamSettingsPageId | null }) {
  // Sticky: once wanted, the runtime stays mounted whatever the mode does next.
  const [wanted, setWanted] = useState(false);
  const [StreamRuntime, setStreamRuntime] = useState(() => FirstStreamRuntime);
  const outputsWanted = useStreamOutputsWanted();
  const watched = useSessionStream((state) => state.watched);
  const peerWants = useSessionStore(({ session }) => wantedByPeer(session, watched));
  if ((placement !== 'none' || outputsWanted || peerWants) && !wanted) setWanted(true);
  const [relay] = useState(() => createStreamShortcutRelay(() => setWanted(true)));
  useEffect(() => registerStudioStarter(() => setWanted(true)), []);
  useEffect(() => {
    const unsubscribe = window.streamApi?.onGlobalHotkey?.(relay.receive);
    const stopWatching = useNativeShortcuts.subscribe(state => { if (state.capturing) relay.cancel(); });
    return () => { stopWatching(); unsubscribe?.(); relay.cancel(); };
  }, [relay]);
  useEffect(() => {
    const prepare = castApi.prepareStreamShortcuts;
    // The first commit renders before the session bridge starts asking, so the store is read again here.
    if (wanted || !prepare || !useSessionStore.getState().resolved) return;
    return loadStreamShortcuts(prepare);
  }, [wanted]);
  if (!wanted) return null;

  return (
    <StreamBoundary fallback={(message, reset) => (
      <StreamPlace placement={placement}>
        <StreamStartPanel failure={message} onRetry={() => { setStreamRuntime(loadStreamRuntime); reset(); }} />
      </StreamPlace>
    )}>
      <Suspense fallback={<StreamPlace placement={placement}><StreamStartPanel /></StreamPlace>}>
        <StreamRuntime relay={relay} placement={placement} settingsPage={settingsPage} />
      </Suspense>
    </StreamBoundary>
  );
}
