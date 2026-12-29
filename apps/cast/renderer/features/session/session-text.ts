import type { Id } from '@lumacast/kernel';
import {
  sessionMemberNames, SESSION_ROLES,
  type SessionEndReason, type SessionJoinRequest, type SessionRole, type SessionRoleRequest, type SessionRoster, type SessionState,
} from '@lumacast/protocol';
import { sessionRoleLabel } from '../../contexts/session/session-store';

export type ActiveSession = Extract<SessionState, { phase: 'active' }>;

const list = new Intl.ListFormat('en', { type: 'conjunction' });

/** "3 operators". */
export function operatorCount(count: number): string {
  return count === 1 ? '1 operator' : `${count} operators`;
}

/** How many people are connected. A host lost to a takeover stays listed, so it can come back. */
export function onlineCount(roster: SessionRoster): number {
  return roster.members.filter((member) => member.online).length;
}

/** "Everything", "View only" or "Show, Stream". */
export function accessText(roles: readonly SessionRole[]): string {
  if (roles.length === SESSION_ROLES.length) return 'Everything';
  return roles.length === 0 ? 'View only' : roles.map(sessionRoleLabel).join(', ');
}

export const rolesOf = (roster: SessionRoster, memberId: Id): SessionRole[] => SESSION_ROLES.filter((role) => roster.owners[role] === memberId);

const rolesText = (roles: readonly SessionRole[]) => (roles.length === SESSION_ROLES.length ? 'everything' : list.format(roles.map(sessionRoleLabel)));

/**
 * The line under a name. The host reads what somebody is and asks for, because the menu beside it says what they
 * control. Everybody else reads it here: "Operator, controls Show".
 */
export function describeMember(session: ActiveSession, memberId: Id): string {
  const { roster, roleRequests, selfId } = session;
  const hosting = roster.hostId === selfId;
  const roles = rolesOf(roster, memberId);
  const asked = roleRequests.filter((request) => request.memberId === memberId).map(({ role }) => role);
  const online = roster.members.find((member) => member.id === memberId)?.online !== false;
  return [
    !online ? 'Offline' : roster.hostId === memberId ? 'Host' : roles.length > 0 ? 'Operator' : 'Viewer',
    ...(roles.length > 0 && !hosting ? [`controls ${rolesText(roles)}`] : []),
    ...(asked.length > 0 ? [`${hosting ? 'wants' : 'asked for'} ${rolesText(asked)}`] : []),
  ].join(', ');
}

export interface PendingAnswers {
  joins: SessionJoinRequest[];
  roles: SessionRoleRequest[];
}

const NOTHING_PENDING: PendingAnswers = { joins: [], roles: [] };

/** What this operator has been asked and has not answered yet. */
export function pendingAnswers(session: SessionState): PendingAnswers {
  if (session.phase !== 'active') return NOTHING_PENDING;
  return { joins: session.joinRequests, roles: session.roleRequests.filter((request) => request.memberId !== session.selfId) };
}

/** Whether anybody is waiting for this operator to say yes or no. */
export function needsAnswer(session: SessionState): boolean {
  if (session.phase === 'off') return session.invites.length > 0;
  const { joins, roles } = pendingAnswers(session);
  return joins.length + roles.length > 0;
}

export const joinRequestTitle = (request: SessionJoinRequest): string => `${request.name} wants to join`;

export function roleRequestTitle(session: ActiveSession, request: SessionRoleRequest): string {
  return `${sessionMemberNames(session.roster).get(request.memberId) ?? 'Someone'} wants to control ${sessionRoleLabel(request.role)}`;
}

/** The member this machine waits for in vain, and everybody whose changes would be missing without it. */
export function describeKeptOut(session: SessionState): { memberId: Id; name: string; missing: string } | null {
  if (session.phase !== 'active' || !session.keptOutBy) return null;
  const { memberId, newerCopies } = session.keptOutBy;
  const names = sessionMemberNames(session.roster);
  const nameOf = (id: Id) => names.get(id) ?? 'The host';
  return { memberId, name: nameOf(memberId), missing: list.format([memberId, ...newerCopies].map(nameOf)) };
}

/** Leaving on purpose needs no explanation. */
export const END_TITLES: Record<Exclude<SessionEndReason, 'left'>, string> = {
  'ended-by-host': 'The host ended the session',
  declined: 'The host declined your request to join',
  'host-lost': 'The connection to the host was lost',
  replaced: 'Another machine is hosting this session now',
  failed: 'The session stopped',
  'not-joined': 'Could not join the session',
};
