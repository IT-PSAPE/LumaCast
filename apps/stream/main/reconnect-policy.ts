/** Capped exponential backoff with jitter for stream output reconnects. */
export interface BackoffOptions {
  baseDelayMs: number;
  maxDelayMs: number;
  /** Fraction of the delay randomised in each direction, 0 to 1. */
  jitter: number;
  random: () => number;
}

export function reconnectDelayMs(attempt: number, options: BackoffOptions): number {
  if (options.baseDelayMs <= 0) return 0;
  const exponent = Math.min(Math.max(attempt - 1, 0), 30);
  const capped = Math.min(options.baseDelayMs * 2 ** exponent, options.maxDelayMs);
  const spread = capped * Math.min(Math.max(options.jitter, 0), 1);
  const offset = (options.random() * 2 - 1) * spread;
  return Math.max(0, Math.round(capped + offset));
}
