import { create } from 'zustand';
import type { RemoteStudioState } from '@lumacast/stream-model';

interface SessionStream {
  /** Client: the host's studio, or null while it is not running. */
  studio: RemoteStudioState | null;
  /** Host: another operator has the Stream page open. */
  watched: boolean;
}

/** What the session says about Stream. Main sends each only when it changes, so it is kept whichever mode is on screen. */
export const useSessionStream = create<SessionStream>(() => ({ studio: null, watched: false }));
