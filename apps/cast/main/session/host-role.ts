import crypto from 'node:crypto';
import {
  SESSION_REFUSALS,
  type SessionActionResult,
  type SessionAnswerJoinInput,
  type SessionAnswerRoleInput,
  type SessionInvitation,
  type SessionJoinRequest,
  type SessionLiveIntent,
  type SessionLiveState,
  type SessionPerformedInput,
  type SessionPerformRequest,
  type SessionProjectChange,
  type SessionRole,
  type SessionRoleRequest,
  type SessionStreamFrame,
  liveIntentRole,
  sessionMemberNames,
  sessionRoleOwnerName,
} from '@lumacast/protocol';
import { parseRemoteStudioCommand } from '@lumacast/stream-model';
import { plainText } from '@lumacast/kernel';
import { sameToken } from './guards';
import { joinCode, joinCommitment, memberIdOf, personProofParts, randomToken, verify, verifyAllegiance, type Allegiance } from './identity';
import { Link, MAX_QUEUED_BYTES, MEMBER_LIMITS, STRANGER_LIMITS, STRANGER_QUEUED_BYTES, startTicking } from './link';
import { givesProject } from './admission';
import { KEPT_OUT, MAX_EPOCH_LEAD, askMember, errorMessage, followersOf, type Answer, type SessionNode } from './node';
import type { Endpoint, Peer } from './node-client';
import { Refusal, type IncomingChannel } from './node-server';
import { addMember, assignRole, canHaveEpoch, hasRoom, memberOf, onlineCount, outranks, rankOf, removeMember, updateMember } from './roster';
import { LANE, type Lane } from './secure-channel';
import {
  context, decodeJoinReveal, decodeMemberControl, decodeMemberProject, readMessage,
  type HeldPosition, type HostControl, type HostProject, type JoinCommit, type MemberControl, type ProbeReply, type SignedText, type WireMember, type WireRoster,
} from './wire';

const MAX_WAITING = 8;
const MAX_UNVERIFIED = 16;
/** Half of them, so one machine cannot keep everybody else out. */
const MAX_UNVERIFIED_PER_ADDRESS = 8;
const MAX_INVITED = 32;
const MAX_PERFORMS_PER_MEMBER = 32;
const MAX_WRITES_PER_MEMBER = 256;
/** In times `lostMs`. More than one try can take. */
const MEETS_EVERY = 15;
const ROLE_NAMES: Record<SessionRole, string> = { show: 'Show', stream: 'Stream', automation: 'Automation' };

/** Somebody asking to join. Shown to the operator only once its key has been proved over a channel. */
interface Joiner {
  requestId: string;
  name: string;
  address: string;
  port: number;
  commitment: string;
  nonce: string;
  startedAt: number;
  revealed: { memberId: string; publicKey: string; code: string; personId: string } | null;
  link: Link | null;
}

interface Invitation extends SessionInvitation {
  /** New for each invitation, so an answer to an earlier one does nothing. */
  token: string;
  roles: SessionRole[];
}

interface MemberLink {
  id: string;
  link: Link;
  /** Told that it is in. Nothing else is sent before that. */
  admitted: boolean;
  /** Has the snapshot, so changes follow it directly. */
  synced: boolean;
  promisedRoles: SessionRole[];
  /** Its signed word that it follows this host. It counts as a member against another host from then on. */
  allegiance: Allegiance | null;
  /** Since when it has followed this host over this connection. */
  followsSince: number | null;
  watching: boolean;
  ackedRevision: number;
  performs: number;
  writes: number;
  writeQueue: Promise<void>;
}

type ExportCallback = (snapshot: { seq: number; message: Buffer; change: SessionProjectChange }, since: SessionProjectChange[]) => void;

function sendControl(link: Link, message: HostControl, key: string | null = null): void {
  link.control(message, key);
}

const projectMessage = (message: HostProject): Buffer => Buffer.from(JSON.stringify(message));

/** This machine runs the show: it owns the roster, checks every request and sends everyone the result. */
export class HostRole {
  readonly kind = 'host';
  private readonly members = new Map<string, MemberLink>();
  private readonly joiners = new Map<string, Joiner>();
  /** By person. They end with this host: whoever takes over does not know them. */
  private readonly invited = new Map<string, Invitation>();
  /** Connections that have not proved who they are, with the address each came from. */
  private readonly unverified = new Map<Link, string>();
  private readonly performs = new Map<string, (result: SessionActionResult) => void>();
  private readonly ackWaiters = new Set<() => void>();
  /** Members of the previous host that answered a probe and should connect any moment. */
  private readonly expected = new Map<string, number>();
  private readonly rivalsAskedAt = new Map<string, number>();
  /** When each member last gave this host its word, also after it has gone. */
  private readonly followedAt = new Map<string, number>();
  private awakeAt = 0;
  /** How often this machine was held up. */
  private stalls = 0;
  /**
   * This machine slept, so somebody may have hosted in its place and changed the project. It looks for them, and
   * gives way to a host that is not in doubt. It is sure again once everybody who could have hosted follows it, or
   * once it has gone on with others and they have left it.
   */
  private doubt: { admitsFrom: number; followed: boolean } | null = null;
  private lookingForSuccessor = false;
  /** When this host took over, or last had anybody with it. */
  private aloneSince: number;
  /** The other host sends its whole project each time, so it is not asked often. */
  private meetsFrom = 0;
  private requests: SessionRoleRequest[] = [];
  private exporting: { callbacks: ExportCallback[]; since: SessionProjectChange[] } | null = null;
  private seq = 0;
  private opened = false;
  private streamWatched = false;
  private stopped = false;
  private stopTicking: () => void = () => undefined;
  private stopListening: () => void = () => undefined;

  constructor(
    private readonly node: SessionNode & { roster: WireRoster },
    /** This machine took over, so the project it hosts is a copy worth keeping. */
    readonly promoted: boolean,
    /** It took over after a sleep, so its copy may lack changes the last host still has. */
    private readonly stale: boolean,
    private readonly stepDown: (winner: Endpoint & { id: string }, known: boolean) => void,
  ) {
    this.aloneSince = node.clock.now();
  }

  get roster(): WireRoster {
    return this.node.roster;
  }

  private get selfId(): string {
    return this.node.identity.id;
  }

  async open(expected: Iterable<string>): Promise<void> {
    const { project, sessionId, epoch, clock, timing } = this.node;
    this.awakeAt = clock.now();
    this.stopListening = project.onChange((change) => this.changed(change));
    if (this.promoted) await project.promote(epoch);
    else await project.beginHosting(sessionId, epoch);
    this.updateGuard();
    await new Promise<void>((resolve, reject) => {
      this.withSnapshot((snapshot, since) => {
        this.opened = true;
        this.node.emit('project', snapshot.change);
        for (const change of since) this.node.emit('project', change);
        resolve();
      }, reject);
    });
    this.awakeAt = clock.now();
    if (this.stopped) return;
    if (this.stale) this.startDoubting(this.awakeAt);
    for (const id of expected) this.expected.set(id, clock.now() + timing.lostMs * 2);
    this.stopTicking = startTicking(clock, timing.heartbeatMs, (now) => this.tick(now));
  }

  /** Tells everyone, waits until they have been told, and goes. */
  async end(): Promise<void> {
    const links = this.links();
    for (const link of links) sendControl(link, { t: 'end' });
    this.stop();
    await Promise.all(links.map((link) => link.channel.finish()));
  }

  /** Goes without a word, as a machine that fails would. */
  close(): void {
    const links = this.links();
    this.stop();
    for (const link of links) link.channel.destroy();
  }

  private links(): Link[] {
    return [
      ...[...this.members.values()].map((member) => member.link),
      ...[...this.joiners.values()].flatMap((joiner) => (joiner.link ? [joiner.link] : [])),
      ...this.unverified.keys(),
    ];
  }

  private stop(): void {
    this.stopped = true;
    this.stopTicking();
    this.stopListening();
    for (const link of this.links()) link.handlers = { message: () => undefined, closed: () => undefined };
    this.members.clear();
    this.joiners.clear();
    this.unverified.clear();
    for (const settle of [...this.performs.values()]) settle({ ok: false, reason: 'The session has ended.' });
    for (const settle of [...this.ackWaiters]) settle();
    if (this.streamWatched) this.node.emit('streamWatched', false);
  }

  /**
   * True when this machine has just come back from being held up for longer than the others wait for a host.
   * Timers can be late after a sleep, so whatever arrives from the network checks this as well.
   */
  private wokeUp(): boolean {
    const { clock, timing } = this.node;
    const now = clock.now();
    const gap = now - this.awakeAt;
    this.awakeAt = now;
    // Until the project is open nothing ticks, and no member is connected that could have replaced this host.
    if (this.stopped || !this.opened || gap <= timing.heartbeatMs * 2) return false;
    this.stalls += 1;
    // The others count from the last thing they heard, which was before this machine stood still. A longer gap
    // gave even a member that was not here the time to come back, find nobody and take over.
    const isLong = gap > timing.lostMs;
    if (isLong ? this.successors().length > 0 : onlineCount(this.roster) > 1) this.startDoubting(isLong ? now + timing.lostMs * 2 : now);
    if (!isLong) {
      for (const link of this.links()) {
        link.lastHeardAt = now;
        link.isHeard = false;
      }
      return false;
    }
    // The other ends have given these up. A member that still wants this host connects again.
    for (const [id, { link }] of [...this.members]) {
      link.handlers = { message: () => undefined, closed: () => undefined };
      link.channel.destroy();
      this.expected.set(id, now + timing.lostMs * 2);
    }
    this.members.clear();
    this.aloneSince = now;
    for (const link of [...this.unverified.keys(), ...[...this.joiners.values()].map((joiner) => joiner.link)]) link?.channel.destroy();
    this.updateWatched();
    for (const check of [...this.ackWaiters]) check();
    return true;
  }

  private successors(): WireMember[] {
    return this.roster.members.filter(({ id, canHost }) => canHost && id !== this.selfId);
  }

  private startDoubting(admitsFrom: number): void {
    this.doubt = { admitsFrom: Math.max(admitsFrom, this.doubt?.admitsFrom ?? 0), followed: false };
  }

  private tick(now: number): void {
    const { timing } = this.node;
    this.wokeUp();
    if (this.members.size > 0) this.aloneSince = now;
    for (const link of this.links()) if (now - link.lastHeardAt > timing.lostMs) link.channel.destroy();
    // It has come back for good, and may host again like anybody else.
    for (const { id, followsSince } of this.members.values()) {
      if (followsSince !== null && now - followsSince >= timing.lostMs * KEPT_OUT) this.node.passedOver.delete(id);
    }
    this.standing();
    if (this.doubt) void this.lookForSuccessor();
    for (const joiner of [...this.joiners.values()]) {
      const allowed = joiner.link ? timing.joinAnswerMs : timing.dialTimeoutMs * 2;
      if (now - joiner.startedAt > allowed) this.dismiss(joiner);
    }
    for (const [id, deadline] of this.expected) {
      if (now < deadline) continue;
      this.expected.delete(id);
      if (!this.members.has(id)) this.setRoster(updateMember(this.roster, id, { online: false }));
    }
  }

  // ─── Roster ─────────────────────────────────────────────────────────

  private setRoster(roster: WireRoster): void {
    if (this.stopped) return;
    const { owners } = this.roster;
    this.node.roster = roster;
    this.requests = this.requests.filter(({ role, memberId }) => memberOf(roster, memberId)?.online && roster.owners[role] !== memberId);
    this.broadcast({ t: 'roster', roster }, 'roster');
    this.sendRequests();
    if (owners.show !== roster.owners.show) this.updateGuard();
    this.node.stateChanged();
  }

  private broadcast(message: HostControl, key: string): void {
    for (const member of this.members.values()) if (member.admitted) sendControl(member.link, message, key);
  }

  /** So that whoever takes over next already knows the member being let in. */
  private async rosterSeen(): Promise<void> {
    const { revision } = this.roster;
    const seen = () => [...this.members.values()].every((member) => !member.admitted || member.ackedRevision >= revision);
    if (seen()) return;
    const { clock, timing } = this.node;
    await new Promise<void>((resolve) => {
      const settle = () => {
        clock.clearTimeout(timer);
        this.ackWaiters.delete(check);
        resolve();
      };
      const check = () => { if (this.stopped || seen()) settle(); };
      const timer = clock.setTimeout(settle, timing.rosterAckMs);
      this.ackWaiters.add(check);
    });
  }

  private updateGuard(): void {
    this.node.project.setLiveGuard({ live: this.node.live, selfOwnsShow: this.roster.owners.show === this.selfId });
  }

  assignRole(role: SessionRole, memberId: string): void {
    const member = memberOf(this.roster, memberId);
    if (!member) throw new Error('That operator is no longer in the session.');
    if (!member.online) throw new Error(`${sessionMemberNames(this.roster).get(member.id)} is not connected.`);
    if (this.roster.owners[role] !== memberId) this.setRoster(assignRole(this.roster, role, memberId));
  }

  requestRole(role: SessionRole, memberId = this.selfId): void {
    if (this.roster.owners[role] === memberId) return;
    if (this.requests.some((request) => request.role === role && request.memberId === memberId)) return;
    this.requests = [...this.requests, { id: crypto.randomUUID(), role, memberId }];
    this.sendRequests();
    this.node.stateChanged();
  }

  /** Only the host decides who controls what, whoever has the role now. */
  answerRole({ requestId, accept }: SessionAnswerRoleInput): void {
    const request = this.requests.find((entry) => entry.id === requestId);
    if (!request) return;
    this.requests = this.requests.filter((entry) => entry !== request);
    if (accept) {
      this.setRoster(assignRole(this.roster, request.role, request.memberId));
      return;
    }
    this.sendRequests();
    this.node.stateChanged();
  }

  get roleRequests(): SessionRoleRequest[] {
    return this.requests;
  }

  private sendRequests(): void {
    for (const member of this.members.values()) {
      if (!member.admitted) continue;
      const requests = this.requests.filter((request) => request.memberId === member.id);
      sendControl(member.link, { t: 'roleRequests', requests }, 'roleRequests');
    }
  }

  // ─── Inviting ───────────────────────────────────────────────────────

  get invitations(): SessionInvitation[] {
    return [...this.invited.values()].map(({ personId, name, status }) => ({ personId, name, status }));
  }

  /** What to keep telling the network while somebody has yet to answer. */
  get openInvitations(): { personId: string; token: string }[] {
    return [...this.invited.values()].filter(({ status }) => status === 'waiting').map(({ personId, token }) => ({ personId, token }));
  }

  invite(people: readonly { id: string; name: string }[], roles: SessionRole[]): void {
    for (const { id, name } of people) {
      this.invited.delete(id);
      if (this.invited.size >= MAX_INVITED) throw new Error('Too many people are invited at once.');
      this.invited.set(id, { personId: id, name, status: 'waiting', token: randomToken(), roles });
      // Already waiting to be let in, so there is nothing left to ask.
      const joiner = [...this.joiners.values()].find((entry) => entry.link && entry.revealed?.personId === id);
      if (joiner) this.letInvitedIn(joiner);
    }
    this.node.stateChanged();
  }

  cancelInvite(personId: string): void {
    if (this.invited.delete(personId)) this.node.stateChanged();
  }

  inviteDeclined(personId: string, token: string): void {
    const invitation = this.invited.get(personId);
    if (invitation?.status !== 'waiting' || invitation.token !== token) return;
    this.invited.set(personId, { ...invitation, status: 'declined' });
    this.node.stateChanged();
  }

  /** True once somebody the host has invited is on their way in, so nobody has to be asked. */
  private letInvitedIn(joiner: Joiner): boolean {
    const invitation = joiner.revealed && this.invited.get(joiner.revealed.personId);
    if (!invitation || !hasRoom(this.roster)) return false;
    this.invited.delete(invitation.personId);
    this.answerJoin({ requestId: joiner.requestId, accept: true, roles: invitation.roles }).catch((error: unknown) => {
      console.warn('[Session] Somebody invited did not get in:', error);
    });
    return true;
  }

  // ─── Asking to join ─────────────────────────────────────────────────

  get joinRequests(): SessionJoinRequest[] {
    return [...this.joiners.values()].flatMap(({ requestId, name, revealed, link }) => (
      revealed && link ? [{ id: requestId, name, code: revealed.code }] : []
    ));
  }

  joinCommit(request: JoinCommit, address: string): object {
    this.standing();
    if (this.doubt && this.node.clock.now() < this.doubt.admitsFrom) throw new Refusal(503, 'The host is reconnecting. Try again in a moment.');
    if (this.joiners.size >= MAX_WAITING) throw new Refusal(429, 'Too many people are waiting to join.');
    if (!hasRoom(this.roster)) throw new Refusal(409, 'The session is full.');
    const name = plainText(request.name, 80);
    if (!name) throw new Refusal(400, 'Bad request');
    const joiner: Joiner = {
      requestId: randomToken(), name, address, port: request.port, commitment: request.commitment, nonce: randomToken(),
      startedAt: this.node.clock.now(), revealed: null, link: null,
    };
    this.joiners.set(joiner.requestId, joiner);
    return {
      requestId: joiner.requestId, commitment: joiner.commitment, publicKey: this.node.identity.publicKey, nonce: joiner.nonce,
      sessionName: this.node.sessionName, hostName: this.node.selfName,
    };
  }

  joinReveal(signed: SignedText, address: string): void {
    const reveal = decodeJoinReveal(JSON.parse(signed.body), context('reveal'));
    const joiner = this.joiners.get(reveal.requestId);
    if (!joiner || joiner.revealed || joiner.address !== address) throw new Refusal(403, 'Forbidden');
    const { sessionId, identity } = this.node;
    const honest = sameToken(joinCommitment(reveal.publicKey, reveal.nonce, joiner.name, joiner.port), joiner.commitment)
      && verify(reveal.publicKey, signed.signature, 'join-reveal', sessionId, signed.body)
      && verify(reveal.personKey, reveal.personProof, 'person', ...personProofParts({
        sessionId, hostKey: identity.publicKey, requestId: reveal.requestId, joinerKey: reveal.publicKey,
      }));
    const memberId = memberIdOf(reveal.publicKey);
    if (!honest || memberOf(this.roster, memberId)) {
      this.joiners.delete(joiner.requestId);
      throw new Refusal(403, 'Forbidden');
    }
    const code = joinCode({
      sessionId, hostKey: identity.publicKey, joinerKey: reveal.publicKey, hostNonce: joiner.nonce, joinerNonce: reveal.nonce,
    });
    joiner.revealed = { memberId, publicKey: reveal.publicKey, code, personId: memberIdOf(reveal.personKey) };
  }

  private joinerById(memberId: string): Joiner | undefined {
    return [...this.joiners.values()].find((joiner) => joiner.revealed?.memberId === memberId);
  }

  channelKey(memberId: string): string | null {
    return memberOf(this.roster, memberId)?.publicKey ?? this.joinerById(memberId)?.revealed?.publicKey ?? null;
  }

  private dismiss(joiner: Joiner): void {
    this.joiners.delete(joiner.requestId);
    if (joiner.link) {
      joiner.link.handlers = { message: () => undefined, closed: () => undefined };
      sendControl(joiner.link, { t: 'declined' });
      void joiner.link.channel.finish();
    }
    this.node.stateChanged();
  }

  async answerJoin({ requestId, accept, roles }: SessionAnswerJoinInput): Promise<void> {
    const joiner = this.joiners.get(requestId);
    if (!joiner?.link || !joiner.revealed) throw new Error('That request is no longer waiting.');
    if (!accept) {
      this.dismiss(joiner);
      return;
    }
    if (!hasRoom(this.roster)) throw new Error('The session is full.');
    const { link, name, address, port } = joiner;
    const { memberId, publicKey } = joiner.revealed;
    this.joiners.delete(requestId);
    link.handlers = { message: (lane, bytes) => this.fromWaiting(link, lane, bytes), closed: () => undefined };
    this.node.stateChanged();

    const canHost = await this.canReach({ id: memberId, publicKey, address, port });
    if (this.stopped) return;
    if (link.channel.isClosed) throw new Error(`${name} is no longer waiting.`);
    const roster = addMember(this.roster, { id: memberId, name, publicKey, addresses: [address], port, canHost, online: true });
    const member = this.connect(memberId, link, [...new Set(roles)]);
    this.setRoster(roster);
    await this.rosterSeen();
    if (this.stopped || link.channel.isClosed) return;
    this.admit(member, null);
  }

  private fromWaiting(link: Link, lane: Lane, bytes: Buffer): void {
    if (lane !== LANE.control) throw new Error('Not let in yet');
    const message = readMessage(decodeMemberControl, bytes);
    if (message.t === 'ping') this.pong(link, message.at);
    else if (message.t === 'leave') link.channel.destroy();
    else throw new Error('Not let in yet');
  }

  private pong(link: Link, at: number): void {
    sendControl(link, { t: 'pong', at, now: this.node.clock.now() });
  }

  // ─── Connections ────────────────────────────────────────────────────

  accept(incoming: IncomingChannel): void {
    this.wokeUp();
    const fromAddress = [...this.unverified.values()].filter((address) => address === incoming.address).length;
    if (this.stopped || this.unverified.size >= MAX_UNVERIFIED || fromAddress >= MAX_UNVERIFIED_PER_ADDRESS) {
      incoming.socket.destroy();
      return;
    }
    const { clock, timing } = this.node;
    const link: Link = new Link({ ...incoming, side: 'listener', limits: STRANGER_LIMITS, maxQueuedBytes: STRANGER_QUEUED_BYTES }, () => clock.now(), {
      message: (lane, bytes) => {
        const message = lane === LANE.control ? readMessage(decodeMemberControl, bytes) : null;
        if (message?.t !== 'auth' || !verify(incoming.publicKey, message.signature, 'channel-dialer', incoming.transcript)) {
          throw new Error('Not who it says it is');
        }
        this.unverified.delete(link);
        clock.clearTimeout(timer);
        this.verified(incoming, link, message);
      },
      closed: () => {
        this.unverified.delete(link);
        clock.clearTimeout(timer);
      },
    });
    const timer = clock.setTimeout(() => link.channel.destroy(), timing.dialTimeoutMs);
    this.unverified.set(link, incoming.address);
    link.channel.start(incoming.head);
  }

  private verified(incoming: IncomingChannel, link: Link, auth: Extract<MemberControl, { t: 'auth' }>): void {
    const { memberId, address } = incoming;
    if (memberOf(this.roster, memberId)) {
      this.returned(memberId, link, { address, port: auth.port }, auth.held);
      return;
    }
    const joiner = this.joinerById(memberId);
    if (!joiner || joiner.link) throw new Error('Nobody is waiting under that name');
    joiner.link = link;
    joiner.startedAt = this.node.clock.now();
    link.handlers = {
      message: (lane, bytes) => this.fromWaiting(link, lane, bytes),
      closed: () => {
        if (this.joiners.delete(joiner.requestId)) this.node.stateChanged();
      },
    };
    if (!this.letInvitedIn(joiner)) this.node.stateChanged();
  }

  private returned(id: string, link: Link, endpoint: Endpoint, held: HeldPosition | null): void {
    const previous = this.members.get(id);
    if (previous) {
      previous.link.handlers = { message: () => undefined, closed: () => undefined };
      previous.link.channel.destroy();
    }
    this.expected.delete(id);
    const member = this.connect(id, link, []);
    this.setRoster(updateMember(this.roster, id, { online: true, addresses: [endpoint.address], port: endpoint.port }));
    this.admit(member, held);
    void this.checkCanHost(member, endpoint);
  }

  private async checkCanHost(member: MemberLink, endpoint: Endpoint): Promise<void> {
    const { id } = member;
    const canHost = await this.canReach({ id, publicKey: memberOf(this.roster, id)!.publicKey, ...endpoint });
    if (this.members.get(id) === member && memberOf(this.roster, id)!.canHost !== canHost) this.setRoster(updateMember(this.roster, id, { canHost }));
  }

  /** That there was no answer says nothing if this machine was held up while it waited. */
  private async canReach(peer: Peer): Promise<boolean> {
    for (;;) {
      const { stalls } = this;
      const reply = await this.node.client.probe(peer, { hosting: true, port: this.node.server.port, sentAt: this.node.clock.now() });
      this.wokeUp();
      if (reply || this.stopped || stalls === this.stalls) return reply !== null;
    }
  }

  private connect(id: string, link: Link, promisedRoles: SessionRole[]): MemberLink {
    const member: MemberLink = {
      id, link, admitted: false, synced: false, promisedRoles, allegiance: null, followsSince: null, watching: false,
      ackedRevision: 0, performs: 0, writes: 0, writeQueue: Promise.resolve(),
    };
    this.members.set(id, member);
    link.channel.setLimits(MEMBER_LIMITS, MAX_QUEUED_BYTES);
    link.handlers = {
      message: (lane, bytes) => {
        if (this.wokeUp()) return;
        if (lane === LANE.control) this.fromMember(member, readMessage(decodeMemberControl, bytes));
        else if (lane === LANE.project) this.write(member, readMessage(decodeMemberProject, bytes));
        else throw new Error('Members do not send pictures');
      },
      closed: () => {
        // First, because it goes by who was still here when this machine was held up.
        this.wokeUp();
        this.disconnected(member);
      },
    };
    return member;
  }

  private admit(member: MemberLink, held: HeldPosition | null): void {
    const { sessionName, epoch, live, stream } = this.node;
    const current = held !== null && this.opened && held.hostId === this.selfId && held.epoch === epoch && held.seq === this.seq;
    member.admitted = true;
    member.synced = current;
    sendControl(member.link, { t: 'admitted', sessionName, epoch, roster: this.roster, resync: !current });
    if (live) sendControl(member.link, { t: 'live', state: live }, 'live');
    sendControl(member.link, { t: 'stream', state: stream ?? null }, 'stream');
    this.sendRequests();
    if (!current) this.sync(member);
  }

  private disconnected(member: MemberLink): void {
    if (this.members.get(member.id) !== member) return;
    this.members.delete(member.id);
    this.setRoster(member.admitted
      ? updateMember(this.roster, member.id, { online: false })
      : removeMember(this.roster, member.id));
    this.updateWatched();
    for (const check of [...this.ackWaiters]) check();
  }

  private fromMember(member: MemberLink, message: MemberControl): void {
    switch (message.t) {
      case 'ping':
        this.pong(member.link, message.at);
        break;
      case 'rosterAck':
        member.ackedRevision = message.revision;
        for (const check of [...this.ackWaiters]) check();
        break;
      case 'follows': {
        const { sessionId, epoch } = this.node;
        const { publicKey } = memberOf(this.roster, member.id)!;
        if (message.epoch !== epoch || !verifyAllegiance(publicKey, message, sessionId, this.selfId, epoch)) throw new Error('Follows somebody else');
        member.allegiance = { at: message.at, signature: message.signature };
        if (this.doubt) this.doubt.followed = true;
        member.followsSince ??= this.node.clock.now();
        this.followedAt.set(member.id, message.at);
        break;
      }
      case 'ready': {
        // Held back until now so that nobody controls the show while they are still copying it.
        const roles = member.promisedRoles.filter((role) => this.roster.owners[role] === this.selfId);
        member.promisedRoles = [];
        if (roles.length > 0) this.setRoster(roles.reduce((roster, role) => assignRole(roster, role, member.id), this.roster));
        break;
      }
      case 'live':
      case 'stream': {
        const answer = (result: SessionActionResult) => {
          member.performs -= 1;
          sendControl(member.link, { t: 'performResult', id: message.id, result });
        };
        member.performs += 1;
        if (member.performs > MAX_PERFORMS_PER_MEMBER) answer({ ok: false, reason: 'Too many actions at once.' });
        else void (message.t === 'live' ? this.performLive(message.intent, member.id) : this.performStream(message.command, member.id)).then(answer);
        break;
      }
      case 'requestRole':
        this.requestRole(message.role, member.id);
        break;
      case 'watch':
        member.watching = message.watching;
        this.updateWatched();
        break;
      case 'resync':
        if (member.admitted && member.synced) this.sync(member);
        break;
      case 'leave':
        this.members.delete(member.id);
        member.link.handlers = { message: () => undefined, closed: () => undefined };
        member.link.channel.destroy();
        this.setRoster(removeMember(this.roster, member.id));
        this.updateWatched();
        for (const check of [...this.ackWaiters]) check();
        break;
      case 'auth':
        throw new Error('Already known');
    }
  }

  // ─── Live actions ───────────────────────────────────────────────────

  private refusal(role: SessionRole, memberId: string): SessionActionResult | null {
    const owner = this.roster.owners[role];
    if (owner === memberId) return null;
    return { ok: false, reason: `${sessionRoleOwnerName(this.roster, role)} controls ${ROLE_NAMES[role]}` };
  }

  performLive(intent: SessionLiveIntent, memberId = this.selfId): Promise<SessionActionResult> {
    const refused = this.refusal(liveIntentRole(intent), memberId);
    return refused ? Promise.resolve(refused) : this.perform({ requestId: crypto.randomUUID(), receivedAtMs: this.node.clock.now(), memberId, kind: 'live', intent });
  }

  performStream(command: unknown, memberId = this.selfId): Promise<SessionActionResult> {
    const refused = this.refusal('stream', memberId);
    if (refused) return Promise.resolve(refused);
    const parsed = parseRemoteStudioCommand(command);
    if (!parsed) return Promise.resolve({ ok: false, reason: 'The host does not know that action.' });
    return this.perform({ requestId: crypto.randomUUID(), receivedAtMs: this.node.clock.now(), memberId, kind: 'stream', command: parsed });
  }

  private perform(request: SessionPerformRequest): Promise<SessionActionResult> {
    const { clock, timing } = this.node;
    return new Promise((resolve) => {
      const settle = (result: SessionActionResult) => {
        clock.clearTimeout(timer);
        this.performs.delete(request.requestId);
        resolve(result);
      };
      const timer = clock.setTimeout(() => settle({ ok: false, reason: 'The host did not answer.' }), timing.performTimeoutMs);
      this.performs.set(request.requestId, settle);
      this.node.emit('perform', request);
    });
  }

  performed({ requestId, result }: SessionPerformedInput): void {
    this.performs.get(requestId)?.(result);
  }

  publishLive(published: SessionLiveState): void {
    // A window that has reloaded knows its project but not its number, and says 0. By now it can show anything committed so far.
    const state = published.contentSeq === 0 && this.seq > 0 ? { ...published, contentSeq: this.seq } : published;
    this.node.live = state;
    this.updateGuard();
    this.broadcast({ t: 'live', state }, 'live');
  }

  publishStream(state: unknown): void {
    this.node.stream = state;
    this.broadcast({ t: 'stream', state: state ?? null }, 'stream');
  }

  publishStreamFrame({ view, data }: SessionStreamFrame): void {
    if (!this.streamWatched) return;
    const message = Buffer.concat([Buffer.from([view === 'program' ? 0 : 1]), data]);
    for (const member of this.members.values()) if (member.watching && member.admitted) member.link.channel.send(LANE.frame, message, view);
  }

  /**
   * Actions still waiting for an answer are not sent again: the window may have run them before it
   * reloaded, and running one twice is worse than telling its operator that nobody answered.
   */
  replay(): void {
    // A new window carries on with the show from this.
    if (this.node.live) this.node.emit('live', this.node.live);
    this.node.emit('streamWatched', this.streamWatched);
  }

  private updateWatched(): void {
    const watched = [...this.members.values()].some((member) => member.watching);
    if (watched === this.streamWatched || this.stopped) return;
    this.streamWatched = watched;
    this.node.emit('streamWatched', watched);
  }

  // ─── Project ────────────────────────────────────────────────────────

  private changed(change: SessionProjectChange): void {
    if (this.stopped || change.epoch !== this.node.epoch) return;
    this.seq = Math.max(this.seq, change.seq);
    // Capped, or a host that claimed the largest time there is would leave the others with changes nobody can read.
    this.node.changedAt = Math.min(Number.MAX_SAFE_INTEGER, Math.max(this.node.changedAt + 1, Math.round(this.node.clock.now())));
    this.exporting?.since.push(change);
    if (this.opened) this.node.emit('project', change);
    const synced = [...this.members.values()].filter((member) => member.synced);
    if (synced.length === 0) return;
    const message = projectMessage({ t: 'change', change, changedAt: this.node.changedAt });
    for (const member of synced) member.link.project(message);
  }

  /**
   * Calls back with a snapshot and every change made after it, in the same turn, so that the caller
   * can go straight on to live changes without missing one. Callers that overlap share one snapshot.
   */
  private withSnapshot(callback: ExportCallback, failed: (error: unknown) => void): void {
    if (this.exporting) {
      this.exporting.callbacks.push(callback);
      return;
    }
    const running = { callbacks: [callback], since: [] as SessionProjectChange[] };
    this.exporting = running;
    this.node.project.exportSnapshot().then(({ epoch, seq, snapshot }) => {
      this.exporting = null;
      if (this.stopped) throw new Error('The session has ended.');
      const since = running.since.filter((change) => change.seq > seq);
      this.seq = Math.max(this.seq, seq);
      const exported = { seq, message: projectMessage({ t: 'snapshot', epoch, seq, changedAt: this.node.changedAt, snapshot }), change: { epoch, seq, kind: 'reset' as const, snapshot } };
      for (const run of running.callbacks) run(exported, since);
    }).catch((error: unknown) => {
      this.exporting = null;
      if (!this.stopped) console.error('[Session] The project could not be copied:', error);
      // Members come back and ask again; only opening the session has nobody to retry it.
      for (const member of [...this.members.values()]) if (member.admitted && !member.synced) member.link.channel.destroy();
      failed(error);
    });
  }

  private sync(member: MemberLink): void {
    member.synced = false;
    this.withSnapshot((snapshot, since) => {
      if (member.link.channel.isClosed) return;
      member.link.project(snapshot.message);
      for (const change of since) member.link.project({ t: 'change', change, changedAt: this.node.changedAt } satisfies HostProject);
      member.synced = true;
    }, () => undefined);
  }

  private write(member: MemberLink, { id, operation, args }: { id: string; operation: string; args: unknown[] }): void {
    const answer = (message: HostProject) => member.link.project(message);
    if (member.writes >= MAX_WRITES_PER_MEMBER) {
      answer({ t: 'refused', id, error: SESSION_REFUSALS.tooMany });
      return;
    }
    member.writes += 1;
    // One at a time per member, so its changes are made in the order it made them.
    member.writeQueue = member.writeQueue.then(async () => {
      try {
        if (this.stopped) return;
        const peer = { memberId: member.id, ownsShow: this.roster.owners.show === member.id };
        const { seq, result } = await this.node.project.executeForPeer(operation, args, peer);
        answer({ t: 'written', id, seq, result });
      } catch (error) {
        answer({ t: 'refused', id, error: errorMessage(error) });
      } finally {
        member.writes -= 1;
      }
    });
  }

  // ─── Two hosts ──────────────────────────────────────────────────────

  private followers(): ProbeReply['followers'] {
    return [...this.members.values()].flatMap(({ id, allegiance, link }) => (allegiance && link.isHeard ? [{ id, ...allegiance }] : []));
  }

  /** What this host tells another one about itself. */
  standing(): Pick<ProbeReply, 'online' | 'doubted' | 'followers'> {
    this.wokeUp();
    const followers = this.followers();
    const { doubt } = this;
    if (doubt && (
      (doubt.followed && this.members.size === 0)
      || this.successors().every((member) => followers.some(({ id }) => id === member.id))
    )) this.doubt = null;
    return { online: 1 + followers.length, doubted: this.doubt !== null, followers };
  }

  /**
   * Something says a member is hosting this session too. That is only a reason to ask it: the answer
   * has to be signed with the key this roster already has.
   */
  async checkRival(id: string, endpoint: Endpoint): Promise<void> {
    const { clock, timing } = this.node;
    this.wokeUp();
    const member = memberOf(this.roster, id);
    if (this.stopped || !member || id === this.selfId || this.members.has(id)) return;
    const askedAt = this.rivalsAskedAt.get(id);
    if (askedAt !== undefined && clock.now() - askedAt < timing.beaconMs / 2) return;
    this.rivalsAskedAt.set(id, clock.now());
    this.node.rumours.set(id, endpoint);
    if (this.doubt) {
      await this.lookForSuccessor();
      return;
    }
    const answer = await askMember(this.node, member, true);
    this.wokeUp();
    if (!answer) return;
    this.tellPassedOver(id, answer);
    const confirmed = await this.confirmedFollowers(id, answer.reply);
    if (!this.doubt && this.losesTo(id, answer.reply, [], confirmed)) this.giveWay(id, answer);
  }

  /** Who follows a member that was passed over, in their own words now. What they signed can be from long ago. */
  private async confirmedFollowers(id: string, reply: ProbeReply): Promise<ReadonlySet<string>> {
    const { node } = this;
    if (!node.passedOver.has(id)) return new Set();
    const signers = [...followersOf(node, id, reply, this.followedAt)].filter((other) => !this.members.has(other));
    const answers = await Promise.all(signers.map((other) => askMember(node, memberOf(this.roster, other)!, true)));
    this.wokeUp();
    return new Set(signers.filter((_other, index) => {
      const said = answers[index]?.reply;
      return said && !said.hosting && said.connected && said.hostId === id;
    }));
  }

  private tellPassedOver(id: string, { reply, peer }: Answer): void {
    const { node } = this;
    if (this.stopped || !reply.hosting || !node.passedOver.has(id)) return;
    void node.client.tellContinued(peer, node.server.port);
    void this.meetAgain(id, { reply, peer });
  }

  private get isAlone(): boolean {
    const { clock, timing } = this.node;
    return !this.stopped && this.opened && this.members.size === 0 && clock.now() - this.aloneSince >= timing.lostMs * KEPT_OUT;
  }

  /**
   * A member this machine went on without may host in earnest by now: it took over later, or its operator went on without
   * this one as well. Neither would give way to the other, so the earlier of the two does if the later gives it the project.
   */
  private async meetAgain(id: string, answer: Answer): Promise<void> {
    const { node } = this;
    const { epoch } = answer.reply;
    const isLater = () => epoch > node.epoch || (epoch === node.epoch && id < this.selfId);
    const now = node.clock.now();
    if (now < this.meetsFrom || !answer.reply.known || !isLater() || !this.isAlone) return;
    this.meetsFrom = now + node.timing.lostMs * MEETS_EVERY;
    const isHost = await givesProject(node, answer.peer, () => this.isAlone);
    this.wokeUp();
    if (isHost && isLater() && this.isAlone) this.giveWay(id, answer);
  }

  /**
   * An operator went on without this host because it took too long to open. It gives way if it took over itself and has been
   * alone for at least as long as an operator has to wait: its copy is kept, and otherwise the two would never meet.
   * Whoever started the session stays.
   */
  async continuedWithout(id: string, endpoint: Endpoint): Promise<void> {
    const member = memberOf(this.roster, id);
    if (!member || !this.promoted || this.node.passedOver.has(id) || !this.isAlone) return;
    this.node.rumours.set(id, endpoint);
    const answer = await askMember(this.node, member, true);
    this.wokeUp();
    if (answer?.reply.hosting && answer.reply.known && answer.reply.epoch > this.node.epoch && this.isAlone) {
      this.node.gaveWayTo = id;
      this.giveWay(id, answer);
    }
  }

  private async lookForSuccessor(): Promise<void> {
    if (this.lookingForSuccessor) return;
    this.lookingForSuccessor = true;
    const { doubt } = this;
    try {
      const answers = new Map<string, Answer>();
      await Promise.all(this.roster.members.filter(({ id }) => id !== this.selfId && !this.members.has(id)).map(async (member) => {
        const answer = await askMember(this.node, member, false);
        if (answer) answers.set(member.id, answer);
      }));
      this.wokeUp();
      // Answers from before a sleep say nothing about what has happened since.
      if (this.doubt !== doubt) return;
      // Another host in doubt cannot say who took over either.
      const witnesses = [...answers].filter(([, { reply }]) => !(reply.hosting && reply.doubted)).map(([id]) => id);
      for (const [id, answer] of answers) this.tellPassedOver(id, answer);
      for (const [id, answer] of answers) {
        const confirmed = await this.confirmedFollowers(id, answer.reply);
        if (this.doubt !== doubt) return;
        if (!this.losesTo(id, answer.reply, witnesses, confirmed)) continue;
        this.giveWay(id, answer);
        return;
      }
    } finally {
      this.lookingForSuccessor = false;
    }
  }

  private losesTo(id: string, reply: ProbeReply, witnesses: readonly string[] = [], confirmed: ReadonlySet<string> = new Set()): boolean {
    const own = this.standing();
    const member = memberOf(this.roster, id);
    if (this.stopped || !member || !reply.hosting || this.members.has(id) || !canHaveEpoch(member, reply.epoch)) return false;
    const { node } = this;
    node.highestEpoch = Math.max(node.highestEpoch, Math.min(reply.epoch, node.epoch + MAX_EPOCH_LEAD));
    // Just held up for a moment: these answer within a heartbeat, or are given up soon.
    if ([...this.members.values()].some(({ link }) => !link.isHeard)) return false;
    // Without those that have followed this host since.
    const isPassedOver = node.passedOver.has(id);
    const theirs = isPassedOver ? confirmed : followersOf(node, id, reply, this.followedAt);
    if (isPassedOver && theirs.size === 0) return false;
    // One machine's word that it took over is enough only when there is nobody else to ask or wait for.
    const others = this.members.size > 0 || [...witnesses, ...this.expected.keys()].some((other) => other !== id);
    // Two whose operators both chose to go on may have done so at once, with members left that can tell neither from the other.
    const bothChose = node.passedOver.size > 0 && reply.doubted;
    if (own.doubted && theirs.size === 0 && others && !bothChose) return false;
    const online = 1 + own.followers.filter((follower) => !theirs.has(follower.id)).length;
    return outranks(rankOf(id, { ...reply, online: 1 + theirs.size }), rankOf(this.selfId, { ...own, online, epoch: node.epoch, changedAt: node.changedAt }));
  }

  private giveWay(id: string, { reply, peer }: Answer): void {
    // Whoever went on by choice stays with whoever it then meets.
    if (this.node.passedOver.size > 0) this.node.gaveWayTo = id;
    this.node.passedOver.delete(id);
    for (const { link, admitted } of this.members.values()) {
      if (admitted) sendControl(link, { t: 'moved', hostId: id, address: peer.address, port: peer.port });
    }
    const links = this.links();
    this.stop();
    for (const link of links) void link.channel.finish();
    this.stepDown({ id, address: peer.address, port: peer.port }, reply.known);
  }
}
