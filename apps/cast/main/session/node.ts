import type { SessionEventPayloads, SessionLiveState } from '@lumacast/protocol';
import { verifyAllegiance, type SessionIdentity } from './identity';
import type { Endpoint, NodeClient, Peer } from './node-client';
import type { NodeServer } from './node-server';
import type { SessionProjectPort } from './ports';
import { memberOf } from './roster';
import type { SessionClock, SessionTiming } from './service-contract';
import type { ProbeReply, WireMember, WireRoster } from './wire';

/** Why a session is over for this machine. */
export interface SessionEnding {
  reason: 'left' | 'ended-by-host' | 'declined' | 'host-lost' | 'replaced' | 'failed';
  message: string | null;
  /** Leave this machine's copy of the project on disk. */
  keepCopy: boolean;
}

/** What hosting and following share, and what survives moving from one to the other. */
export interface SessionNode {
  readonly sessionId: string;
  readonly identity: SessionIdentity;
  readonly selfName: string;
  readonly project: SessionProjectPort;
  readonly timing: SessionTiming;
  readonly clock: SessionClock;
  readonly client: NodeClient;
  readonly server: NodeServer;
  sessionName: string;
  /** Null until the host lets this machine in. */
  roster: WireRoster | null;
  epoch: number;
  /** Every epoch this machine has heard of is at most this, so a promotion never reuses one. */
  highestEpoch: number;
  /** When this machine last gave a host its word that it follows it. */
  followedAt: number;
  /**
   * When the project this machine has open for the session was last changed. The host's clock says when, but
   * always later than the change before, so what builds on a project counts as newer whatever the clocks say.
   */
  changedAt: number;
  /** The last live and stream state, whoever published it. */
  live: SessionLiveState | null;
  stream: unknown;
  /** Host clock minus this machine's. */
  clockOffsetMs: number;
  /** Where a member last answered, when that differs from the roster. */
  readonly hints: Map<string, Endpoint>;
  /** Where a beacon says a member is now. Anybody can replay a beacon, so this is only tried as well. */
  readonly rumours: Map<string, Endpoint>;
  /** When a member without a host last asked this machine who it follows. */
  readonly searching: Map<string, number>;
  /** Members whose word that they host counts for nothing here unless somebody follows them, because the operator said so. */
  readonly passedOver: Set<string>;
  /** The host whose operator went on without this machine. It is followed although this machine's copy may be newer. */
  gaveWayTo: string | null;
  /** Members whose project was older than the one here while this machine looked for a host. */
  readonly olderCopies: Set<string>;
  emit<K extends keyof SessionEventPayloads>(event: K, payload: SessionEventPayloads[K]): void;
  stateChanged(): void;
  finish(ending: SessionEnding): void;
}

export function peersOf(node: SessionNode, member: WireMember): Peer[] {
  const hint = node.hints.get(member.id);
  const rumour = node.rumours.get(member.id);
  const endpoints: Endpoint[] = [
    ...(hint ? [hint] : []), ...member.addresses.map((address) => ({ address, port: member.port })), ...(rumour ? [rumour] : []),
  ];
  const seen = new Set<string>();
  return endpoints
    .filter(({ address, port }) => !seen.has(`${address}:${port}`) && seen.add(`${address}:${port}`))
    .map((endpoint) => ({ id: member.id, publicKey: member.publicKey, ...endpoint }));
}

/** In times `lostMs`: how long a member that says it hosts may keep others out before their operators are asked. */
export const KEPT_OUT = 5;

/** The host's clock, which everybody has measured their own against. */
export function sessionNow(node: SessionNode): number {
  return node.clock.now() + node.clockOffsetMs;
}

/** Each takeover adds one. A rival that claims to be further ahead than this is not believed. */
export const MAX_EPOCH_LEAD = 32;

export interface Answer { reply: ProbeReply; peer: Peer }

/** The first of a member's addresses that answers with that member's signature. */
export async function askMember(node: SessionNode, member: WireMember, hosting: boolean): Promise<Answer | null> {
  const asked = peersOf(node, member).map(async (peer) => {
    const reply = await node.client.probe(peer, { hosting, port: node.server.port, sentAt: sessionNow(node) });
    if (!reply) throw new Error('No answer');
    return { reply, peer };
  });
  const answer = await Promise.any(asked).catch(() => null);
  if (answer) node.hints.set(member.id, { address: answer.peer.address, port: answer.peer.port });
  return answer;
}

/** The members that have signed that they follow this host, unless they have given their word to somebody else since. */
export function followersOf(
  node: SessionNode & { roster: WireRoster }, hostId: string, { epoch, followers }: ProbeReply, followedSince: ReadonlyMap<string, number> = new Map(),
): Set<string> {
  return new Set(followers.filter(({ id, at, signature }) => {
    const member = id === node.identity.id || id === hostId ? undefined : memberOf(node.roster, id);
    return member && at > (followedSince.get(id) ?? -1) && verifyAllegiance(member.publicKey, { at, signature }, node.sessionId, hostId, epoch);
  }).map(({ id }) => id));
}

/**
 * Whether anybody else shows that a member hosts. What a member says itself counts before what it signed once. One that
 * does not answer counts by its signature for a later epoch than this machine has been in; an earlier one is history.
 */
export function isFollowed(replies: ReadonlyMap<string, ProbeReply>, hostId: string, signers: ReadonlySet<string>, ownEpoch: number): boolean {
  const follows = ({ hosting, connected, hostId: followed }: ProbeReply) => !hosting && connected && followed === hostId;
  return [...replies].some(([id, reply]) => id !== hostId && follows(reply))
    || (replies.get(hostId)!.epoch > ownEpoch && [...signers].some((id) => !replies.has(id)));
}

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}
