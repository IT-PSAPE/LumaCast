/** What a recording or the replay buffer just did, for a host app's event log. */
export type RecordingEvent = { output: 'recording' | 'replay' } & (
  | { type: 'started' | 'paused' | 'resumed' | 'stopped' }
  /** `partial`: it failed before, and this is what there was until then. */
  | { type: 'saved'; file: string; partial?: true }
  /** It did not start, or it ended by itself. Told once for each. */
  | { type: 'failed'; error: string }
  /** The file could not be written. The replay buffer itself goes on. */
  | { type: 'save-failed'; error: string }
);
