export interface MediaActivationInput {
  wasActive: boolean;
  active: boolean;
  restartOnEntry: boolean;
  playOnEntry: boolean;
  ended: boolean;
}

export type MediaActivationDecision = 'preserve' | 'pause' | 'play' | 'restart';

/** Decides how a media element should respond to a change in active state. */
export function decideMediaActivation({
  wasActive,
  active,
  restartOnEntry,
  playOnEntry,
  ended,
}: MediaActivationInput): MediaActivationDecision {
  if (!active) return 'pause';
  if (wasActive) return 'preserve';
  if (restartOnEntry) return 'restart';
  if (playOnEntry && !ended) return 'play';
  return 'preserve';
}
