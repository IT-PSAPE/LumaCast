import { useEffect, useRef } from 'react';
import { sessionMemberNames, SESSION_ROLES, isSessionHost, type SessionInvite, type SessionRole, type SessionState } from '@lumacast/protocol';
import { useConfirm, useToast, type ToastOptions } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { readableError } from '@renderer/runtime/readable-error';
import { sessionRoleLabel, setSessionNotifier, useSessionStore } from '../../contexts/session/session-store';
import { openSessionPopover, useSessionPopover } from '../../contexts/session-popover-context';
import { confirmJoin } from './live-output';
import { END_TITLES, describeKeptOut, joinRequestTitle, pendingAnswers, roleRequestTitle, type ActiveSession } from './session-text';

const declinedId = (role: SessionRole) => `session-declined-${role}`;
/** The pop-over only shows that a declined request is gone, and says nothing about a copy until the session is over. */
const KEPT_COPY_ID = 'session-kept-copy';
const ALWAYS_SHOWN = new Set([...SESSION_ROLES.map(declinedId), KEPT_COPY_ID]);
const OPEN_SESSION = { label: 'Open Session', onClick: openSessionPopover };

/** What an operator who is not looking at the pop-over has to hear about when the session changes. */
export function sessionChangeNotices(previous: SessionState, next: SessionState): ToastOptions[] {
  if (next.phase === 'off') {
    const keptCopy = next.keptCopy && (previous.phase !== 'off' || previous.keptCopy?.id !== next.keptCopy.id) ? next.keptCopy : null;
    const end = previous.phase !== 'off' && next.lastEnd && next.lastEnd.reason !== 'left'
      ? { title: END_TITLES[next.lastEnd.reason], message: next.lastEnd.message }
      : null;
    if (!end && !keptCopy) return [];
    const kept = keptCopy ? `A copy of ${keptCopy.name} was kept` : null;
    return [{
      id: 'session-end',
      tone: end ? 'warning' : 'info',
      title: end?.title ?? kept ?? undefined,
      description: (end ? [end.message, kept] : []).filter(Boolean).join('\n') || undefined,
      duration: null,
      action: OPEN_SESSION,
    }];
  }
  if (previous.phase !== 'active' || next.phase !== 'active' || previous.sessionId !== next.sessionId) return [];
  if (!isSessionHost(previous) && isSessionHost(next)) {
    return [{ id: 'session-hosting', tone: 'warning', title: 'You are now hosting the session', duration: null, action: OPEN_SESSION }];
  }
  const names = sessionMemberNames(next.roster);
  const asked = (session: ActiveSession, role: SessionRole) => session.roleRequests.some((request) => request.role === role && request.memberId === session.selfId);
  const notices: ToastOptions[] = [];
  const keptCopy = next.keptCopy && previous.keptCopy?.id !== next.keptCopy.id ? next.keptCopy : null;
  if (keptCopy || (isSessionHost(previous) && !isSessionHost(next))) {
    // Only whoever started the session hosts its first epoch, from their own library.
    const kept = keptCopy ? `Your copy of ${keptCopy.name} was kept. You can save it after you leave.`
      : previous.epoch === 1 ? 'Your own library keeps the project as you had it.' : undefined;
    notices.push({
      id: KEPT_COPY_ID, tone: 'warning', duration: null, title: `${names.get(next.roster.hostId) ?? 'Somebody else'} is hosting the session now`, description: kept,
    });
  }
  for (const role of SESSION_ROLES) {
    const id = `session-role-${role}`;
    const wasMine = previous.roster.owners[role] === previous.selfId;
    const isMine = next.roster.owners[role] === next.selfId;
    if (isMine && !wasMine) {
      notices.push({ id, tone: 'success', title: `You now control ${sessionRoleLabel(role)}` });
    } else if (wasMine && !isMine) {
      notices.push({ id, tone: 'info', title: `${names.get(next.roster.owners[role]) ?? 'Someone else'} now controls ${sessionRoleLabel(role)}` });
    } else if (!isMine && previous.epoch === next.epoch && asked(previous, role) && !asked(next, role) && next.connection === 'connected') {
      notices.push({ id: declinedId(role), tone: 'info', title: `Your request to control ${sessionRoleLabel(role)} was not accepted` });
    }
  }
  return notices;
}

/** Brings session requests, invites and changes to an operator whose pop-over is closed. Mounted once. */
export function SessionNotices() {
  const session = useSessionStore((state) => state.session);
  const { isOpen } = useSessionPopover();
  const { toast, dismiss } = useToast();
  const confirm = useConfirm();
  const previousRef = useRef(session);
  const announcedRef = useRef(new Set<string>());

  useEffect(() => setSessionNotifier((reason) => {
    toast({ id: 'session-refused', tone: 'warning', title: reason, action: OPEN_SESSION });
  }), [toast]);

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = session;
    if (previous === session) return;
    if (!isSessionHost(session)) dismiss('session-hosting');
    for (const notice of sessionChangeNotices(previous, session)) {
      if (!isOpen || ALWAYS_SHOWN.has(notice.id ?? '')) toast(notice);
    }
  }, [dismiss, isOpen, session, toast]);

  useEffect(() => {
    // Asked and answered in one place. What the answer led to is in the pop-over, so a yes to somebody new opens it.
    const question = (title: string, answer: (accept: boolean) => Promise<unknown>, opens: boolean): ToastOptions => {
      const reply = (accept: boolean) => {
        answer(accept).then(() => { if (accept && opens) openSessionPopover(); }, (cause: unknown) => {
          const reason = readableError(cause);
          const { session: now } = useSessionStore.getState();
          // A join that failed is explained where the session ended.
          if (now.phase !== 'off' || now.lastEnd?.message !== reason) toast({ id: 'session-refused', tone: 'warning', title: reason });
        });
      };
      return {
        title, duration: null,
        secondaryAction: { label: 'Decline', onClick: () => reply(false) },
        action: { label: 'Accept', onClick: () => reply(true) },
      };
    };
    const acceptInvite = async ({ listingId, sessionName }: SessionInvite) => {
      if (!await confirmJoin(confirm, sessionName)) return;
      openSessionPopover();
      await castApi.sessionJoin({ listingId });
    };
    const waiting = new Map<string, () => ToastOptions>();
    if (session.phase === 'off') {
      for (const invite of session.invites) {
        waiting.set(`session-invite-${invite.id}`, () => question(
          `${invite.hostName} invited you to join`,
          (accept) => (accept ? acceptInvite(invite) : castApi.sessionDeclineInvite({ inviteId: invite.id })),
          false,
        ));
      }
    }
    const { joins, roles } = pendingAnswers(session);
    for (const request of joins) {
      waiting.set(`session-join-${request.id}`, () => question(
        joinRequestTitle(request), (accept) => castApi.sessionAnswerJoin({ requestId: request.id, accept, roles: [] }), true,
      ));
    }
    if (session.phase === 'active') {
      for (const request of roles) {
        waiting.set(`session-ask-${request.id}`, () => question(
          roleRequestTitle(session, request), (accept) => castApi.sessionAnswerRole({ requestId: request.id, accept }), false,
        ));
      }
    }
    const keptOut = describeKeptOut(session);
    if (keptOut) {
      waiting.set('session-kept-out', () => ({ tone: 'warning', title: `${keptOut.name} has not let this computer back in`, duration: null, action: OPEN_SESSION }));
    }
    const announced = announcedRef.current;
    for (const id of announced) {
      if (isOpen || !waiting.has(id)) dismiss(id);
      if (!waiting.has(id)) announced.delete(id);
    }
    for (const [id, notice] of waiting) {
      if (announced.has(id)) continue;
      announced.add(id);
      if (!isOpen) toast({ ...notice(), id });
    }
  }, [confirm, dismiss, isOpen, session, toast]);

  // Opening the pop-over shows what these said.
  useEffect(() => {
    if (!isOpen) return;
    dismiss('session-end');
    dismiss('session-refused');
    dismiss('session-hosting');
  }, [dismiss, isOpen]);

  return null;
}
