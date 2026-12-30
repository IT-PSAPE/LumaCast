/** What a recording or the replay buffer just did, for a host app's event log. */
export type RecordingEvent = { output: 'recording' | 'replay' } & (
  | { type: 'started' | 'paused' | 'resumed' | 'stopped' }
  | { type: 'saved'; file: string }
  | { type: 'failed'; error: string }
);
