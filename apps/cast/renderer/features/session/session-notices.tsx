import { useEffect, useRef } from 'react';
import { sessionMemberNames, SESSION_ROLES, isSessionHost, type SessionRole, type SessionState } from '@lumacast/protocol';
import { useToast, type ToastOptions } from '@lumacast/ui';
import { sessionRoleLabel, setSessionNotifier, useSessionStore } from '../../contexts/session/session-store';
import { openSessionDialog, useSessionDialog } from '../../contexts/session-dialog-context';
import { END_TITLES, joinRequestTitle, pendingAnswers, roleRequestTitle, type ActiveSession } from './session-text';

const declinedId = (role: SessionRole) => `session-declined-${role}`;
/** The dialog only shows that a declined request is gone. */
const DECLINED_IDS = new Set(SESSION_ROLES.map(declinedId));
const OPEN_SESSION = { label: 'Open Session', onClick: openSessionDialog };

/** What an operator who is not looking at the dialog has to hear about when the session changes. */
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

/** Brings session requests and changes to an operator whose dialog is closed. Mounted once. */
export function SessionNotices() {
  const session = useSessionStore((state) => state.session);
  const { isOpen } = useSessionDialog();
  const { toast, dismiss } = useToast();
  const previousRef = useRef(session);
  const announcedRef = useRef(new Set<string>());

  useEffect(() => setSessionNotifier((reason) => {
    toast({ id: 'session-refused', tone: 'warning', title: reason, action: OPEN_SESSION });
  }), [toast]);

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = session;
    if (previous === session) return;
    for (const notice of sessionChangeNotices(previous, session)) {
      if (!isOpen || DECLINED_IDS.has(notice.id ?? '')) toast(notice);
    }
  }, [isOpen, session, toast]);

  useEffect(() => {
    const { joins, roles } = pendingAnswers(session);
    const waiting = new Map<string, string>(joins.map((request) => [`session-join-${request.id}`, joinRequestTitle(request)]));
    if (session.phase === 'active') {
      for (const request of roles) waiting.set(`session-ask-${request.id}`, roleRequestTitle(session, request));
    }
    const announced = announcedRef.current;
    for (const id of announced) {
      if (isOpen || !waiting.has(id)) dismiss(id);
      if (!waiting.has(id)) announced.delete(id);
    }
    for (const [id, title] of waiting) {
      if (announced.has(id)) continue;
      announced.add(id);
      if (!isOpen) toast({ id, title, duration: null, action: OPEN_SESSION });
    }
  }, [dismiss, isOpen, session, toast]);

  // Opening the dialog shows what these said.
  useEffect(() => {
    if (!isOpen) return;
    dismiss('session-end');
    dismiss('session-refused');
    dismiss('session-hosting');
  }, [dismiss, isOpen]);

  return null;
}
