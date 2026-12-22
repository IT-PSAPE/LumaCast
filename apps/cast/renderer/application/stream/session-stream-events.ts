import { useEffect } from 'react';
import { create } from 'zustand';
import { parseRemoteStudioState, type RemoteStudioState } from '@lumacast/stream-model';
import { castApi } from '../../runtime/cast-gateway';

interface SessionStream {
  /** Client: the host's studio, or null while it is not running. */
  studio: RemoteStudioState | null;
  /** Host: another operator has the Stream page open. */
  watched: boolean;
}

/** What the session says about Stream. Main sends each only when it changes, so it is kept whichever mode is on screen. */
export const useSessionStream = create<SessionStream>(() => ({ studio: null, watched: false }));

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
