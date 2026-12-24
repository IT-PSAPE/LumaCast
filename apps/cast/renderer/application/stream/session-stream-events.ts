import { useEffect } from 'react';
import { parseRemoteStudioState } from '@lumacast/stream-model';
import { useSessionStream } from '../../contexts/session/session-stream';
import { castApi } from '../../runtime/cast-gateway';

export function useSessionStreamEvents(): void {
  useEffect(() => {
    const unsubscribers = [
      castApi.onSessionStream?.((state) => useSessionStream.setState({ studio: parseRemoteStudioState(state) })),
      castApi.onSessionStreamWatched?.((watched) => useSessionStream.setState({ watched })),
    ];
    // Main repeats what it last sent. This window may have been reloaded, and Stream mounts after the first ask.
    void castApi.sessionGetState?.().catch(() => undefined);
    return () => { for (const unsubscribe of unsubscribers) unsubscribe?.(); };
  }, []);
}
