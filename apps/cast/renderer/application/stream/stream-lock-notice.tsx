import { SessionLockLine } from '../../features/session';

/** Who controls Stream, for the studio and for a machine watching it. One element, so it never re-renders the studio. */
export const STREAM_LOCK_NOTICE = <SessionLockLine controls="stream" className="shrink-0 px-3 py-2" />;
