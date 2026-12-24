import { lazy, Suspense, useEffect, useState } from 'react';
import { EmptyState } from '@lumacast/ui';
import { useSessionStore } from '../../contexts/session/session-store';
import { useSessionStream } from '../../contexts/session/session-stream';
import { castApi } from '../../runtime/cast-gateway';
import { StreamBoundary } from './stream-boundary';
import { StreamOutputsFailure } from './stream-outputs-failure';
import { StreamPlace, type StreamPlacement } from './stream-place';
import { StreamStartPanel } from './stream-start-panel';

const loadRemoteScreen = () => lazy(() => import('../../screens/stream/remote-page'));

/** Stream on a machine that follows a session's host. Nothing in here can start this machine's own studio. */
export function RemoteStreamHost({ placement }: { placement: StreamPlacement }) {
  const [RemoteStreamScreen, setRemoteStreamScreen] = useState(loadRemoteScreen);
  // Another machine can take over as host, and it starts out with nobody watching.
  const epoch = useSessionStore(({ session }) => session.phase === 'active' ? session.epoch : null);
  const visible = placement === 'screen';
  useEffect(() => {
    if (epoch === null) return;
    // Said off screen too: a window reloaded on the Stream page never got to say it had stopped.
    void castApi.sessionWatchStream(visible).catch(() => undefined);
    if (!visible) return;
    return () => { void castApi.sessionWatchStream(false).catch(() => undefined); };
  }, [visible, epoch]);
  useEffect(() => () => useSessionStream.setState({ studio: null }), []);

  return (
    <>
      <StreamOutputsFailure message="Stream runs on the session's host." />
      <StreamPlace placement={placement}>
        {visible ? (
          <StreamBoundary fallback={(message, reset) => (
            <StreamStartPanel failure={message} onRetry={() => { setRemoteStreamScreen(loadRemoteScreen); reset(); }} />
          )}>
            <Suspense fallback={<StreamStartPanel />}><RemoteStreamScreen /></Suspense>
          </StreamBoundary>
        ) : (
          <EmptyState.Root fill><EmptyState.Title>Stream is set up on the session's host</EmptyState.Title></EmptyState.Root>
        )}
      </StreamPlace>
    </>
  );
}
