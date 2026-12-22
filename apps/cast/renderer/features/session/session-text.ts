import type { Id } from '@lumacast/kernel';
import {
  sessionMemberNames, SESSION_ROLES,
  type SessionEndReason, type SessionJoinRequest, type SessionRoleRequest, type SessionRoster, type SessionState,
} from '@lumacast/protocol';
import { sessionRoleLabel } from '../../contexts/session/session-store';

export type ActiveSession = Extract<SessionState, { phase: 'active' }>;

const list = new Intl.ListFormat('en', { type: 'conjunction' });

/** "3 operators". */
export function operatorCount(count: number): string {
  return count === 1 ? '1 operator' : `${count} operators`;
}

/** "482 913", so two people can read it to each other. */
export function formatSessionCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** How many people are connected. A host lost to a takeover stays listed, so it can come back. */
export function onlineCount(roster: SessionRoster): number {
  return roster.members.filter((member) => member.online).length;
}

/** "Hosting, controls Show and Stream". */
export function describeMember(roster: SessionRoster, memberId: Id): string {
  const roles = SESSION_ROLES.filter((role) => roster.owners[role] === memberId).map(sessionRoleLabel);
  const access = roles.length > 0 ? `controls ${list.format(roles)}` : 'view only';
  const parts = [
    ...(roster.members.find((member) => member.id === memberId)?.online === false ? ['offline'] : []),
    ...(roster.hostId === memberId ? ['hosting'] : []),
    access,
  ].join(', ');
  return parts.charAt(0).toUpperCase() + parts.slice(1);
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

export const joinRequestTitle = (request: SessionJoinRequest): string => `${request.name} wants to join`;

export function roleRequestTitle(session: ActiveSession, request: SessionRoleRequest): string {
  return `${sessionMemberNames(session.roster).get(request.memberId) ?? 'Someone'} wants to control ${sessionRoleLabel(request.role)}`;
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
