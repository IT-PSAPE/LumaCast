import { flushSync } from 'react-dom';
import {
  isSessionClient, isSessionHost, liveIntentRole, sessionRoleOwnerName,
  type SessionActionResult, type SessionLiveIntent, type SessionLiveState, type SessionPerformRequest, type SessionState,
} from '@lumacast/protocol';
import { castApi } from '@renderer/runtime/cast-gateway';
import { readableError } from '@renderer/runtime/readable-error';
import {
  getAppliedSessionSeq, hasSessionContent, subscribeAppliedSessionSeq, useAppStore,
} from '../../contexts/app-store';
import {
  applyLiveState, emptyLiveState, isLivePublishingHeld, performLiveIntent, readLiveState, readOperatorSettings, subscribeLiveChange,
  type OperatorSettings,
} from '../../contexts/session/live-ports';
import { followsHost, getSession, performForPeer, sessionRoleLabel, useSessionStore } from '../../contexts/session/session-store';
import { performStreamCommand } from '../../contexts/session/stream-performer';

/** One action often changes several providers. They are published together. */
const PUBLISH_DELAY_MS = 30;
/** Corrects media drift, and repairs a client whose window has just reloaded. */
const RESAMPLE_MS = 5_000;
/** Main tells the sender that nobody answered after 5 s, so by then the action must not run any more. */
const PERFORM_WITHIN_MS = 4_000;

export function connectSession(): () => void {
  let connected = true;
  /** The host's newest state. Kept until its content is here, and shown again when the clock offset is corrected. */
  let latest: SessionLiveState | null = null;
  let latestShown = false;
  /** This machine carries on someone else's show, so ending the session takes that show down. */
  let tookOver = false;
  /** Mute, volume and the like as this operator had them before following someone else's show. */
  let ownSettings: OperatorSettings | null = null;
  /** The latest departure whose project is still being read back. */
  let departure: object | null = null;
  /** Main has answered this window's question, and has repeated the last live state before it did. */
  let answered = false;
  /** This window opened on a machine that is already the host, so the show is still to be put back. */
  let restoring = false;
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  let publishedSeq: number | null = null;

  // ── Host: publishing ──

  function publish() {
    if (publishTimer) clearTimeout(publishTimer);
    publishTimer = null;
    if (restoring || !isSessionHost(getSession()) || isLivePublishingHeld()) return;
    publishedSeq = getAppliedSessionSeq();
    const state = readLiveState(publishedSeq ?? 0);
    if (!state) return;
    void castApi.sessionPublishLive(state).catch((error: unknown) => {
      console.error('[SessionBridge] Failed to publish the live state:', error);
    });
  }

  function publishSoon() {
    if (publishTimer || !isSessionHost(getSession())) return;
    publishTimer = setTimeout(publish, PUBLISH_DELAY_MS);
  }

  // ── Host: running other operators' actions ──

  /** Main checked the role when the action arrived, but the action may have waited here since. */
  function liveRefusal(intent: SessionLiveIntent, { memberId, receivedAtMs }: SessionPerformRequest): string | null {
    const session = getSession();
    if (session.phase !== 'active' || !isSessionHost(session)) return 'This machine is no longer the host';
    if (restoring || Date.now() - receivedAtMs >= PERFORM_WITHIN_MS) return 'The host is busy. Try again';
    const role = liveIntentRole(intent);
    if (session.roster.owners[role] !== memberId) return `${sessionRoleOwnerName(session.roster, role)} controls ${sessionRoleLabel(role)}`;
    return null;
  }

  async function perform(request: SessionPerformRequest): Promise<SessionActionResult> {
    if (request.kind === 'stream') {
      if (!isSessionHost(getSession())) return { ok: false, reason: 'This machine is no longer the host' };
      return performStreamCommand(request.command, request.memberId, request.receivedAtMs);
    }
    const reason = liveRefusal(request.intent, request);
    if (reason) return { ok: false, reason };
    // Rendered before the next request, which may build on this one.
    return flushSync(() => performForPeer(() => performLiveIntent(request.intent)));
  }

  async function answer(request: SessionPerformRequest) {
    const result = await perform(request).catch((error: unknown): SessionActionResult => {
      console.error('[SessionBridge] An operator\'s action failed:', error);
      return { ok: false, reason: readableError(error) };
    });
    await castApi.sessionPerformed({ requestId: request.requestId, result }).catch((error: unknown) => {
      console.error('[SessionBridge] Failed to answer an operator:', error);
    });
  }

  // ── Client: showing the host's state ──

  function showLatest() {
    const session = getSession();
    if (!latest || latestShown || session.phase !== 'active' || !isSessionClient(session)) return;
    if (!hasSessionContent(latest.contentSeq)) return;
    latestShown = true;
    const { clockOffsetMs } = session;
    const state = latest;
    flushSync(() => applyLiveState(state, clockOffsetMs));
  }

  const clearLive = () => flushSync(() => applyLiveState(emptyLiveState(ownSettings), 0));

  function forgetLatest() {
    latest = null;
    latestShown = false;
  }

  // ── Host: after its window reloaded ──

  /** Puts back what main last held, following it until it is all here, as a machine that takes over does. */
  function restore() {
    if (!restoring || !answered) return;
    if (latest) {
      if (!useAppStore.getState().snapshot || !readLiveState(0)) return;
      const state = latest;
      flushSync(() => applyLiveState(state, 0));
      forgetLatest();
    }
    restoring = false;
    flushSync(() => useSessionStore.setState({ clearing: departure !== null }));
    publish();
  }

  // ── Changes of place ──

  /** Lets this machine run things again once its own project has replaced the host's. */
  function waitForOwnProject() {
    const current = {};
    departure = current;
    const finish = () => {
      if (!connected || departure !== current) return;
      departure = null;
      flushSync(() => useSessionStore.setState({ clearing: false }));
    };
    // Main tells the project store of the departure in this same event, perhaps after us. The read it then
    // queues is done, or has failed, when a write queued behind it gets its turn.
    setTimeout(() => {
      useAppStore.getState().mutateWithResult(async () => ({ result: undefined }), null, null).then(finish, finish);
    }, 0);
  }

  function changeSession(session: SessionState) {
    const previous = getSession();
    const followed = followsHost({ session: previous, clearing: false });
    const follows = followsHost({ session, clearing: false });
    const wasClient = isSessionClient(previous);
    if (!isSessionHost(session)) restoring = false;
    else if (!useSessionStore.getState().resolved) {
      restoring = !answered || latest !== null;
      // Every takeover starts a new epoch, and this window cannot remember one.
      tookOver = session.phase === 'active' && session.epoch > 1;
    }

    const leaves = (followed && !follows && !isSessionHost(session)) || (tookOver && session.phase === 'off');
    if (leaves) {
      // Still following while it is taken down, so nothing reacts as if an operator had cleared it.
      flushSync(() => useSessionStore.setState({ clearing: true }));
      clearLive();
      ownSettings = null;
      waitForOwnProject();
    } else if (follows) {
      departure = null;
      // A show taken over and handed on again is not this operator's own.
      if (!followed) ownSettings ??= readOperatorSettings();
    }
    flushSync(() => useSessionStore.setState({ session, clearing: departure !== null || restoring, resolved: true }));

    if (session.phase === 'off') tookOver = false;
    else if (isSessionHost(session) && wasClient) tookOver = true;
    else if (follows) tookOver = false;

    if (!follows && !restoring) forgetLatest();
    else if (restoring) restore();
    else if (!followed) clearLive();
    else if (previous.phase === 'active' && session.phase === 'active') {
      // A new host numbers content afresh, so what the old one sent can no longer be placed.
      if (previous.epoch !== session.epoch) forgetLatest();
      else if (previous.clockOffsetMs !== session.clockOffsetMs) latestShown = false;
    }

    showLatest();
    if (isSessionHost(session)) {
      // Other machines are waiting to see that the show goes on.
      if (wasClient) publish();
      else publishSoon();
    }
  }

  // ── Wiring ──

  useSessionStore.setState({ resolved: false });
  let heard = false;
  const unsubscribes = [
    castApi.onSessionState?.((session) => {
      heard = true;
      changeSession(session);
    }),
    castApi.onSessionLive?.((state) => {
      // Main repeats itself to a host whenever part of its window asks. Only a window that has just opened needs it.
      if (useSessionStore.getState().resolved && isSessionHost(getSession()) && !restoring) return;
      latest = state;
      latestShown = false;
      showLatest();
    }),
    castApi.onSessionPerform?.((request) => { void answer(request); }),
    subscribeAppliedSessionSeq(() => {
      showLatest();
      // Numbering started again, so what was published names a change nobody will ever reach.
      const seq = getAppliedSessionSeq();
      if (seq !== null && (publishedSeq === null || seq < publishedSeq)) publishSoon();
    }),
    // A reloaded client has no numbers to wait for, only its project to load.
    useAppStore.subscribe((state, before) => {
      if (state.snapshot === before.snapshot) return;
      showLatest();
      restore();
    }),
    subscribeLiveChange(publishSoon),
  ];
  const resample = setInterval(publish, RESAMPLE_MS);

  const main = castApi.sessionGetState?.();
  if (!main) useSessionStore.setState({ resolved: true });
  void main?.then((session) => {
    if (!connected) return;
    answered = true;
    if (heard) restore();
    else changeSession(session);
  }).catch((error: unknown) => {
    console.error('[SessionBridge] Failed to get the session state:', error);
    if (!connected) return;
    answered = true;
    useSessionStore.setState({ resolved: true });
    restore();
  });

  return () => {
    connected = false;
    if (publishTimer) clearTimeout(publishTimer);
    clearInterval(resample);
    for (const unsubscribe of unsubscribes) unsubscribe?.();
  };
}
