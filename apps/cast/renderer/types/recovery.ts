/** Renderer-side view of the cast-local crash-recovery bridge exposed by the preload. */
export interface LiveRecoveryState {
  itemRef: { type: 'presentation' | 'lyric'; id: string };
  playlistEntryId: string | null;
  slideId: string;
}

export interface RecoveryInfo {
  recovered: boolean;
  liveState: LiveRecoveryState | null;
}

export interface CastRecoveryApi {
  reportLiveState: (state: LiveRecoveryState | null) => void;
  takeRecoveryInfo: () => Promise<RecoveryInfo>;
}
