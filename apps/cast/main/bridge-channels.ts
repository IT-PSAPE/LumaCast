/**
 * Channel names for the cast-local renderer bridge. Constants only (no Node or
 * Electron imports) so the sandboxed preload bundle can import it.
 */
export const RECOVERY_CHANNELS = {
  reportLiveState: 'cast:recovery:report-live-state',
  takeRecoveryInfo: 'cast:recovery:take-info',
  reloadRenderer: 'cast:recovery:reload-renderer',
} as const;

export const PATH_GRANT_CHANNELS = {
  grantDroppedPath: 'cast:path-grants:dropped',
} as const;
