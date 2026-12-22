import { useCallback, useEffect, useRef } from 'react';
import { RemoteStudioBridge, type RemoteStudioBridgeProps } from '@lumacast/stream-studio';
import { isSessionHost, sessionRoleOwnerName } from '@lumacast/protocol';
import { getSession } from '../../contexts/session/session-store';
import { registerStreamPerformer } from '../../contexts/session/stream-performer';
import { castApi } from '../../runtime/cast-gateway';
import { useSessionStream } from './session-stream-events';

// The session can end while something is on its way; there is nobody left to tell.
const publish = (sent: Promise<void>) => { void sent.catch(() => undefined); };
const publishState: RemoteStudioBridgeProps['onState'] = (state) => publish(castApi.sessionPublishStream(state));
const publishFrame: RemoteStudioBridgeProps['onFrame'] = (frame) => publish(castApi.sessionPublishStreamFrame(frame));

/** Main checks the role when a command arrives. It can move while the command waits its turn, for this machine's operator too. */
function streamRefusal(memberId: string): string | null {
  const session = getSession();
  if (session.phase !== 'active' || !isSessionHost(session)) return 'This machine is no longer the host';
  return session.roster.owners.stream === memberId ? null : `${sessionRoleOwnerName(session.roster, 'stream')} controls Stream`;
}

/** Host: lets the other operators in the session see and, when they hold the role, drive this studio. */
export function SessionStreamBridge() {
  const watched = useSessionStream((state) => state.watched);
  const unregister = useRef<(() => void) | null>(null);
  const setPerformer = useCallback<RemoteStudioBridgeProps['onPerformer']>((perform) => {
    unregister.current?.();
    unregister.current = perform && registerStreamPerformer((command, memberId, receivedAtMs?: number) => (
      perform(command, { refusal: () => streamRefusal(memberId), receivedAtMs })
    ));
  }, []);
  useEffect(() => () => { unregister.current?.(); unregister.current = null; }, []);
  return <RemoteStudioBridge watched={watched} onState={publishState} onFrame={publishFrame} onPerformer={setPerformer} />;
}
