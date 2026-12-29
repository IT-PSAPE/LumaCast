import { SESSION_ROLES, type SessionRole } from '@lumacast/protocol';
import { MAX_MEMBERS, type ProbeReply, type WireMember, type WireRoster } from './wire';

// Who is in the session, and who hosts it when the host is gone. No I/O here.

export function memberOf(roster: WireRoster, id: string): WireMember | undefined {
  return roster.members.find((member) => member.id === id);
}

export function onlineCount(roster: WireRoster): number {
  return roster.members.filter((member) => member.online).length;
}

export function createRoster(host: WireMember): WireRoster {
  return { revision: 1, hostId: host.id, members: [host], owners: { show: host.id, stream: host.id, automation: host.id } };
}

function changed(roster: WireRoster, next: Partial<WireRoster>): WireRoster {
  return { ...roster, ...next, revision: roster.revision + 1 };
}

/** Full only while everyone listed is online; otherwise whoever has been gone since joining first makes room. */
export function hasRoom(roster: WireRoster): boolean {
  return roster.members.length < MAX_MEMBERS || roster.members.some((member) => !member.online);
}

export function addMember(roster: WireRoster, member: Omit<WireMember, 'joinOrder'>): WireRoster {
  let current = roster;
  if (current.members.length >= MAX_MEMBERS) {
    const gone = current.members.filter((entry) => !entry.online).sort((a, b) => a.joinOrder - b.joinOrder)[0];
    if (!gone) throw new Error('The session is full.');
    current = removeMember(current, gone.id);
  }
  const joinOrder = Math.max(...current.members.map((entry) => entry.joinOrder)) + 1;
  return changed(current, { members: [...current.members, { ...member, joinOrder }] });
}

export function updateMember(roster: WireRoster, id: string, update: Partial<Omit<WireMember, 'id' | 'publicKey'>>): WireRoster {
  return changed(roster, { members: roster.members.map((member) => (member.id === id ? { ...member, ...update } : member)) });
}

function ownersWithout(roster: WireRoster, id: string, heir: string): WireRoster['owners'] {
  const owners = { ...roster.owners };
  for (const role of SESSION_ROLES) if (owners[role] === id) owners[role] = heir;
  return owners;
}

/** Its roles go back to the host. */
export function removeMember(roster: WireRoster, id: string): WireRoster {
  return changed(roster, {
    members: roster.members.filter((member) => member.id !== id),
    owners: ownersWithout(roster, id, roster.hostId),
  });
}

export function assignRole(roster: WireRoster, role: SessionRole, id: string): WireRoster {
  return changed(roster, { owners: { ...roster.owners, [role]: id } });
}

/** The lost host stays listed, so it can come back, and its roles go to the new one. */
export function promoteMember(roster: WireRoster, id: string, reachable: ReadonlySet<string>): WireRoster {
  return changed(roster, {
    hostId: id,
    members: roster.members.map((member) => ({ ...member, online: member.id === id || reachable.has(member.id) })),
    owners: ownersWithout(roster, roster.hostId, id),
  });
}

export type FailoverDecision =
  | { kind: 'follow'; hostId: string }
  | { kind: 'promote' }
  /** The new host does not know this machine, so it has to ask to join again. */
  | { kind: 'forgotten' }
  | { kind: 'wait' };

export interface FailoverView {
  selfId: string;
  roster: WireRoster;
  epoch: number;
  /** This machine slept, so it cannot say who should have taken over, and its copy may be behind. */
  stale: boolean;
  /** When the copy on this machine was last changed. */
  changedAt: number;
  /** Answers to this round's probes of everyone else, `online` being what they proved. A member that did not answer is absent. */
  replies: ReadonlyMap<string, ProbeReply>;
  /** Members looking for a host that asked this machine lately. Some of them cannot be asked back. */
  searching: ReadonlySet<string>;
  /** The operator chose to go on without a host. */
  hasChosen?: boolean;
  /** The others have had their turn since. */
  insists?: boolean;
  /** The host this machine gave way to because its operator went on without this one. */
  gaveWayTo?: string | null;
}

/** How many of the members that could host come before this one: those that stayed awake first, then the newest copies. */
export function placeInLine({ selfId, roster, stale, changedAt, replies }: FailoverView): number {
  const self = memberOf(roster, selfId)!;
  return roster.members.filter(({ id, canHost, joinOrder }) => {
    const reply = replies.get(id);
    if (!canHost || !reply || reply.hosting) return false;
    if (reply.doubted !== stale) return stale;
    return stale && reply.changedAt !== changedAt ? reply.changedAt > changedAt : joinOrder < self.joinOrder;
  }).length;
}

/** What to do once the host named in the roster cannot be reached, or cannot say whether it was replaced. */
export function decideFailover({ selfId, roster, epoch, stale, changedAt, replies, searching, hasChosen = false, insists = false, gaveWayTo = null }: FailoverView): FailoverDecision {
  const lostHost = roster.hostId;
  const { canHost: mayHost } = memberOf(roster, selfId)!;
  // The newest copy that somebody could host. One that slept also takes the word of the others, unless its
  // operator chose to go on: whoever has the newest copy may not have anybody to choose for them.
  const newest = Math.max(mayHost ? changedAt : 0, ...(stale && !hasChosen ? roster.members : []).flatMap(({ id, canHost }) => {
    const reply = id === selfId || !canHost ? undefined : replies.get(id);
    return reply && !reply.hosting ? [reply.changedAt] : [];
  }));
  // A host in doubt that nobody follows gives way as soon as somebody with a newer copy hosts.
  const hosts = roster.members.filter(({ id }) => {
    const reply = id === selfId ? undefined : replies.get(id);
    return reply?.hosting && (id === gaveWayTo || !(reply.doubted && reply.online === 1 && reply.changedAt < newest));
  });
  const isHost = (id: string) => hosts.some((member) => member.id === id);
  const others = roster.members.filter((member) => member.id !== selfId && member.id !== lostHost);
  const answered = others.filter((member) => replies.has(member.id));

  const candidates = roster.members
    .filter(({ id, canHost }) => id === selfId || (id !== lostHost && canHost && replies.has(id) && (isHost(id) || !replies.get(id)!.hosting)))
    .sort((a, b) => a.joinOrder - b.joinOrder);
  const isBehind = (id: string) => (id === selfId ? stale : replies.get(id)!.doubted);
  const copyOf = (id: string) => (id === selfId ? changedAt : replies.get(id)!.changedAt);

  /** Nobody who should have been first is still there and disagrees. */
  const isElected = (id: string): boolean => {
    const claim = replies.get(id)!;
    const successor = replies.get(lostHost);
    if (successor && !successor.hosting && successor.hostId === id) return true;
    if (claim.epoch <= epoch) return false;
    const order = memberOf(roster, id)!.joinOrder;
    // The host is back but may have been replaced. Only somebody who was in line before this machine is believed over it.
    if (isHost(lostHost) && order > memberOf(roster, selfId)!.joinOrder) return false;
    return candidates.every((candidate) => {
      if (candidate.id === id || candidate.id === selfId || candidate.joinOrder > order) return true;
      const reply = replies.get(candidate.id)!;
      return reply.hostId === id && reply.connected;
    });
  };

  /** For a machine that slept: nobody follows this host as far as it can prove, and somebody who stayed awake does not either. */
  const isDisputed = (id: string): boolean => id !== lostHost && replies.get(id)!.online === 1 && answered.some((member) => {
    const reply = replies.get(member.id)!;
    return member.id !== id && !reply.hosting && !reply.doubted && !(reply.hostId === id && reply.connected);
  });

  const claims = hosts.filter((member) => (
    stale ? canHaveEpoch(member, replies.get(member.id)!.epoch) && !isDisputed(member.id) : member.id !== lostHost && isElected(member.id)
  ));
  if (claims.length === 0 && isHost(lostHost)) claims.push(memberOf(roster, lostHost)!);
  if (claims.length > 0) {
    const known = claims.filter((member) => replies.get(member.id)!.known);
    const best = (known.length > 0 ? known : claims).reduce((a, b) => (outranks(rankOf(a.id, replies.get(a.id)!), rankOf(b.id, replies.get(b.id)!)) ? a : b));
    return known.length > 0 ? { kind: 'follow', hostId: best.id } : { kind: 'forgotten' };
  }

  if (answered.some((member) => replies.get(member.id)!.hostId === lostHost && replies.get(member.id)!.connected)) return { kind: 'wait' };
  if (insists && mayHost) return { kind: 'promote' };
  // Nobody else can be heard either, so the fault is most likely this machine's own link.
  const isolated = answered.length === 0 && !others.some((member) => searching.has(member.id));
  if (onlineCount(roster) > 2 && isolated) return { kind: 'wait' };

  // The first in line that has been awake, or else whoever has the newest copy.
  const elected = candidates.find(({ id }) => !isBehind(id)) ?? candidates.reduce((a, b) => (copyOf(b.id) > copyOf(a.id) ? b : a));
  return elected.id === selfId && mayHost ? { kind: 'promote' } : { kind: 'wait' };
}

export interface HostRank { id: string; online: number; epoch: number; doubted: boolean; changedAt: number }

export function rankOf(id: string, { online, epoch, doubted, changedAt }: Pick<ProbeReply, 'online' | 'epoch' | 'doubted' | 'changedAt'>): HostRank {
  return { id, online, epoch, doubted, changedAt };
}

/**
 * Which of two hosts of one session goes on. `online` counts the host and the members proved to follow it.
 * One that somebody follows comes before one that nobody follows, and then one in doubt gives way to one that
 * is not. Between two in doubt the newer project goes on; between two that are not, the larger group and then
 * the one that hosted first. The order is total, so any number of hosts that can see each other end up with one.
 */
export function outranks(a: HostRank, b: HostRank): boolean {
  if (a.online > 1 !== b.online > 1) return a.online > 1;
  if (a.doubted !== b.doubted) return b.doubted;
  if (a.doubted) {
    if (a.changedAt !== b.changedAt) return a.changedAt > b.changedAt;
    if (a.epoch !== b.epoch) return a.epoch > b.epoch;
  }
  if (a.online !== b.online) return a.online > b.online;
  if (a.epoch !== b.epoch) return a.epoch < b.epoch;
  return a.id < b.id;
}

/** The first epoch belongs to whoever started the session. */
export function canHaveEpoch(member: WireMember, epoch: number): boolean {
  return epoch > 1 || (epoch === 1 && member.joinOrder === 0);
}
