import { create } from 'zustand';
import {
  sessionRoleOwnerName, SESSION_OFF, isSessionClient, isSessionHost, liveIntentRole, ownsSessionRole,
  type SessionActionResult, type SessionLiveIntent, type SessionRole, type SessionState,
} from '@lumacast/protocol';
import { castApi } from '../../runtime/cast-gateway';

interface SessionStoreState {
  session: SessionState;
  /** False only while a fresh renderer is still asking main whether a session is running. */
  resolved: boolean;
  /**
   * This machine is on its way out of someone else's session: the show is being taken down, and then its own
   * project read back. Until that is done nothing here may run, because what is loaded is still the host's.
   * Also true while a host whose window reloaded puts the show back.
   */
  clearing: boolean;
}

/** This machine's place in a multi-operator session. Written only by the session bridge. */
export const useSessionStore = create<SessionStoreState>(() => ({ session: SESSION_OFF, resolved: true, clearing: false }));

export const getSession = (): SessionState => useSessionStore.getState().session;

const isCopying = (session: SessionState): boolean => session.phase === 'joining' && session.stage === 'copying';

/**
 * True while this machine must not run anything live by itself: automations, schedules, auto-clear and
 * clear-when-missing all belong to the host. It starts with the project copy, before the session is active.
 */
export const followsHost = ({ session, clearing }: Pick<SessionStoreState, 'session' | 'clearing'> = useSessionStore.getState()): boolean => (
  clearing || isSessionClient(session) || isCopying(session)
);
export const useFollowsHost = (): boolean => useSessionStore(followsHost);

const ROLE_LABELS: Record<SessionRole, string> = { show: 'Show', stream: 'Stream', automation: 'Automation' };
export const sessionRoleLabel = (role: SessionRole): string => ROLE_LABELS[role];

/** Who holds a role this operator does not. The lock reason starts with this name. */
export function sessionLockOwner(session: SessionState, role: SessionRole): string | null {
  return session.phase === 'active' && !ownsSessionRole(session, role) ? sessionRoleOwnerName(session.roster, role) : null;
}

/** Why this operator cannot use a role's live controls, or null when they can. */
export function sessionLockReason(session: SessionState, role: SessionRole): string | null {
  if (isCopying(session)) return 'Joining the session';
  if (session.phase !== 'active') return null;
  const owner = sessionLockOwner(session, role);
  if (owner !== null) return `${owner} controls ${ROLE_LABELS[role]}`;
  if (isSessionClient(session) && session.connection !== 'connected') return 'Reconnecting to the host';
  return null;
}

const lockReason = ({ session, clearing }: SessionStoreState, role: SessionRole): string | null => (
  sessionLockReason(session, role) ?? (clearing ? (isSessionHost(session) ? 'Restoring the show' : 'Leaving the session') : null)
);

/** For controls: disabled when a reason comes back. */
export function useSessionLock(role: SessionRole): string | null {
  return useSessionStore((state) => lockReason(state, role));
}

export const useIsSessionClient = (): boolean => useSessionStore((state) => isSessionClient(state.session));
export const useIsSessionHost = (): boolean => useSessionStore((state) => isSessionHost(state.session));

type Notify = (reason: string) => void;
let notify: Notify = () => undefined;
/** Set once by the session UI so a refused shortcut or menu command says why. */
export function setSessionNotifier(next: Notify): () => void {
  notify = next;
  return () => { if (notify === next) notify = () => undefined; };
}
/** Tells the operator why main or the host refused something they did. */
export const notifySession: Notify = (reason) => notify(reason);

let performing = 0;
/** Runs another operator's action on the host. Main has already checked their role. Synchronous work only. */
export function performForPeer<T>(run: () => T): T {
  performing += 1;
  try {
    return run();
  } finally {
    performing -= 1;
  }
}

/** Set while `settleLive` is triggering an action: its outcomes go to that caller, not to the notifier. */
let outcomes: Promise<SessionActionResult>[] | null = null;

/**
 * Triggers a live action for a caller that must know whether it happened. Resolves with what `run` returned once
 * the host has accepted, and throws the readable reason when the action was refused or the host did not answer.
 * It covers what `run` asks for before its first await. An action that has nothing to do simply succeeds.
 */
export async function settleLive<T>(run: () => T): Promise<Awaited<T>> {
  const outer = outcomes;
  const collected: Promise<SessionActionResult>[] = [];
  let returned: T;
  outcomes = collected;
  try {
    returned = run();
  } finally {
    outcomes = outer;
  }
  const [value, results] = await Promise.all([returned, Promise.all(collected)]);
  const failed = results.find((result) => !result.ok);
  if (failed && !failed.ok) throw new Error(failed.reason);
  return value;
}

/**
 * The one gate every live action passes. True means run it here. False means it
 * was refused (the operator or `settleLive`'s caller is told) or sent to the host.
 */
export function admitLive(intent: SessionLiveIntent): boolean {
  return admitLiveAll([intent]);
}

/** One action that needs several intents, such as starting every timer. All of them belong to one role. */
export function admitLiveAll(intents: readonly SessionLiveIntent[]): boolean {
  const session = getSession();
  const [first] = intents;
  if (performing > 0 || !first) return true;
  const reason = lockReason(useSessionStore.getState(), liveIntentRole(first));
  if (reason) {
    if (outcomes) outcomes.push(Promise.resolve({ ok: false, reason }));
    else notify(reason);
    return false;
  }
  if (!isSessionClient(session)) return true;
  const sent = sendToHost(intents);
  if (outcomes) outcomes.push(sent);
  else void sent.then((result) => { if (!result.ok) notify(result.reason); });
  return false;
}

async function sendToHost(intents: readonly SessionLiveIntent[]): Promise<SessionActionResult> {
  const results = await Promise.all(intents.map((intent) => (
    castApi.sessionSendLive(intent).catch(() => ({ ok: false as const, reason: 'The host did not answer' }))
  )));
  return results.find((result) => !result.ok) ?? { ok: true };
}
