import { useLayoutEffect } from 'react';
import { connectSession } from './session-connection';

/** Ties this machine's live providers to the session. Mount it once, below all of them. */
export function SessionBridge() {
  // Before any provider's effects, so startup triggers wait until main has said whether a session is running.
  useLayoutEffect(() => connectSession(), []);
  return null;
}
