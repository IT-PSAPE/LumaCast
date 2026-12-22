import { TooltipProvider } from '@lumacast/ui';
import { RemoteStreamPage, type RemoteStreamPageProps } from '@lumacast/stream-studio';
import '@lumacast/stream-studio/styles.css';
import { useSessionLock, useSessionStore } from '../../contexts/session/session-store';
import { useSessionStream } from '../../application/stream/session-stream-events';
import { STREAM_LOCK_NOTICE } from '../../application/stream/stream-lock-notice';
import { castApi } from '../../runtime/cast-gateway';

const subscribeToFrames: RemoteStreamPageProps['subscribeToFrames'] = (listener) => castApi.onSessionStreamFrame(listener);
const send: RemoteStreamPageProps['send'] = (command) => castApi.sessionSendStream(command);

/** The Stream screen in a session run by another machine: its studio, watched and driven from here. */
export default function RemoteStreamScreen() {
  const studio = useSessionStream((state) => state.studio);
  const lockedReason = useSessionLock('stream');
  const clockOffsetMs = useSessionStore(({ session }) => session.phase === 'active' ? session.clockOffsetMs : 0);
  return (
    <TooltipProvider>
      <RemoteStreamPage state={studio} subscribeToFrames={subscribeToFrames} lockedReason={lockedReason} lockNotice={STREAM_LOCK_NOTICE} clockOffsetMs={clockOffsetMs} send={send} />
    </TooltipProvider>
  );
}
