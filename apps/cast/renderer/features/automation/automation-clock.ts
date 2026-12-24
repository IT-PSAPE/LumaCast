import type { AutomationClock } from '@lumacast/automation';

export const AUTOMATION_REAL_CLOCK: AutomationClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};
