import crypto from 'node:crypto';
import {
  SESSION_REFUSALS,
  type SessionActionResult,
  type SessionLiveIntent,
  type SessionProjectChange,
  type SessionRole,
  type SessionRoleRequest,
  decodeSessionStreamFrame,
} from '@lumacast/protocol';
import { parseRemoteStudioState } from '@lumacast/stream-model';
import { sign, signAllegiance } from './identity';
import { HOST_LIMITS, Link, startTicking } from './link';
import { KEPT_OUT, MAX_EPOCH_LEAD, askMember, errorMessage, followersOf, isFollowed, type Answer, type SessionNode } from './node';
import type { OpenedChannel, Peer } from './node-client';
import type { SessionWriteResult } from './ports';
import { decideFailover, memberOf, placeInLine } from './roster';
import { LANE, type Lane } from './secure-channel';
import {
  context, decodeHostControl, decodeHostProject, readMessage,
  type HeldPosition, type HostControl, type HostProject, type MemberControl, type ProbeReply, type WireRoster,
} from './wire';

const CLOCK_SAMPLES = 8;
/** Smaller corrections than this would only make the renderer redraw. */
const CLOCK_STEP_MS = 10;
const MAX_RESYNCS = 3;
const LOST_WRITE = SESSION_REFUSALS.lostBeforeSaved;
const NOT_CONNECTED = SESSION_REFUSALS.notConnected;

interface PendingWrite {
  resolve(result: SessionWriteResult): void;
  reject(error: Error): void;
  /** The host's answer, waiting for the change it names to be applied here. */
  answer: SessionWriteResult | null;
}

interface HostLink {
  link: Link;
  peer: Peer;
  /** Waiting for a snapshot; changes before it are part of it. */
  awaitingSnapshot: boolean;
  admitted: boolean;
  openedAt: number;
  /** Its project was older than the copy here, which therefore has something that it lacks. */
  isOlder: boolean;
  samples: { roundTrip: number; offset: number }[];
}

/** This machine follows a host, and looks for the next one when the host is gone. */
export class ClientRole {
  readonly kind = 'client';
  stage: 'waiting' | 'copying' | 'active';
  connection: 'connected' | 'reconnecting' | 'taking-over' = 'connected';
  roleRequests: SessionRoleRequest[] = [];
  private current: HostLink | null = null;
  private applied: HeldPosition | null = null;
  private readonly writes = new Map<string, PendingWrite>();
  private readonly actions = new Map<string, (result: SessionActionResult) => void>();
  /** Project work in the order it arrived. */
  private queue: Promise<void> = Promise.resolve();
  private resyncs = 0;
  private watching = false;
  private searching = false;
  /** The best host found last time could not say whether it had been replaced. */
  private hostWasDoubted = false;
  /** Members that say they host and have not let this machine in, and since when. */
  private readonly waitingFor = new Map<string, number>();
  /** The one this machine tried last, or waits because of, as far as the others could tell then. */
  private tried: { id: string; epoch: number; followed: boolean; canGoOn: boolean; newerCopies: string[] } | null = null;
  /** The operator was offered to go on without a host in this outage, so others may have done so. */
  private wasAsked = false;
  /** When the operator chose to go on without a host. */
  private choseAt: number | null = null;
  private awakeAt: number;
  /** This machine slept, or gave way as the host, and has not been in step with a host since. */
  private isStale: boolean;
  private staleSince: number;
  private stopped = false;
  private wake: (() => void) | null = null;
  private readonly stopTicking: () => void;

  constructor(
    private readonly node: SessionNode,
    private readonly options: {
      /** This machine hosted the session until now, so it starts out active and still has that project open. */
      wasHost: boolean;
      beforeFirstCopy(): Promise<void>;
      /** Puts the copy that is open away for the operator, because the next one lacks some of it. */
      keepCopy(): Promise<void>;
      takeOver(reachable: ReadonlySet<string>): void;
    },
  ) {
    this.stage = options.wasHost ? 'active' : 'waiting';
    this.isStale = options.wasHost;
    this.awakeAt = this.staleSince = node.clock.now();
    this.stopTicking = startTicking(node.clock, node.timing.heartbeatMs, (now, stalled) => {
      this.checkAwake();
      // Time alone can make the choice appear.
      if (this.waitingFor.size > 0) {
        if (this.keptOutBy) this.wasAsked = true;
        node.stateChanged();
      }
      const host = this.current;
      if (!host) return;
      if (stalled) host.link.lastHeardAt = now;
      // A joiner waits for the host's operator. A member that comes back is let in at once, or by nobody.
      const isKeptOut = this.stage === 'active' && !host.admitted && now - host.openedAt > node.timing.lostMs * KEPT_OUT;
      if (isKeptOut || now - host.link.lastHeardAt > node.timing.lostMs) host.link.channel.destroy();
      else this.send({ t: 'ping', at: now });
    });
  }

  get isConnected(): boolean {
    return this.current?.admitted === true;
  }

  /** Its copy may lack changes that somebody else has. */
  get isBehind(): boolean {
    this.checkAwake();
    return this.isStale;
  }

  /** Timers can be late after a sleep, so whatever depends on this checks it first. */
  private checkAwake(): void {
    const now = this.node.clock.now();
    if (now - this.awakeAt > this.node.timing.heartbeatMs * 2) {
      this.isStale = true;
      this.staleSince = now;
      // What happened meanwhile is not known, so everybody gets their time again.
      this.waitingFor.clear();
      if (this.choseAt !== null) this.choseAt = now + this.node.timing.lostMs;
    }
    this.awakeAt = now;
  }

  /** The member that has kept this machine out for so long that its operator may choose to go on without it. */
  get keptOutBy(): { memberId: string; newerCopies: string[] } | null {
    const { tried } = this;
    if (!tried || tried.followed || !tried.canGoOn || this.stage !== 'active' || this.connection !== 'reconnecting') return null;
    const since = this.waitingFor.get(tried.id);
    if (since === undefined || this.node.clock.now() - since < this.node.timing.lostMs * KEPT_OUT) return null;
    return { memberId: tried.id, newerCopies: tried.newerCopies };
  }

  /** The operator goes on without a member that says it hosts. Whoever turns out to follow it is still believed. */
  continueWithout(id: string): void {
    const { node, tried } = this;
    if (!tried || this.keptOutBy?.memberId !== id) throw new Error('The session has changed. Check it and try again.');
    node.passedOver.add(id);
    // So that it can tell which of the two came later, should it be a host after all.
    node.highestEpoch = Math.max(node.highestEpoch, Math.min(tried.epoch, node.epoch + MAX_EPOCH_LEAD));
    this.choseAt = node.clock.now();
    this.waitingFor.delete(id);
    this.tried = null;
    this.node.stateChanged();
    if (this.current) this.current.link.channel.destroy();
    else this.wake?.();
  }

  /** This machine's operator chose to go on without a host, which may still have changes that are not here. */
  get hasChosen(): boolean {
    return this.choseAt !== null;
  }

  private isIn(): void {
    this.connection = 'connected';
    // The choice was for this outage only.
    this.node.passedOver.clear();
    this.node.gaveWayTo = null;
    this.node.olderCopies.clear();
    this.waitingFor.clear();
    this.wasAsked = false;
    this.choseAt = null;
  }

  /** The copy here is the host's, and the host has answered something this machine did at that time. */
  private inStep(askedAt: number): void {
    this.checkAwake();
    if (this.connection === 'connected' && askedAt >= this.staleSince) this.isStale = false;
  }

  private send(message: MemberControl): void {
    this.current?.link.control(message);
  }

  // ─── Connection ─────────────────────────────────────────────────────

  attach(peer: Peer, opened: OpenedChannel): void {
    if (this.stopped) {
      opened.socket.destroy();
      return;
    }
    const { clock, hints, identity, server } = this.node;
    const link: Link = new Link({ ...opened, side: 'dialer', limits: HOST_LIMITS }, () => clock.now(), {
      message: (lane, bytes) => this.receive(host, lane, bytes),
      closed: () => this.lost(host),
    });
    const host: HostLink = { link, peer, awaitingSnapshot: false, admitted: false, openedAt: clock.now(), samples: [], isOlder: this.wasAsked && this.node.olderCopies.has(peer.id) };
    this.current = host;
    hints.set(peer.id, { address: peer.address, port: peer.port });
    this.send({ t: 'auth', signature: sign(identity, 'channel-dialer', opened.transcript), port: server.port, held: this.applied });
    this.send({ t: 'ping', at: clock.now() });
    link.channel.start(opened.head);
  }

  async leave(): Promise<void> {
    const host = this.current;
    this.send({ t: 'leave' });
    this.stop();
    await host?.link.channel.finish();
  }

  stop(): void {
    this.stopped = true;
    this.stopTicking();
    this.wake?.();
    this.dropPending();
    if (this.current) this.current.link.handlers = { message: () => undefined, closed: () => undefined };
  }

  close(): void {
    const host = this.current;
    this.stop();
    host?.link.channel.destroy();
  }

  /** Settles once project work already under way has finished. */
  settled(): Promise<void> {
    return this.queue;
  }

  private dropPending(): void {
    const writes = [...this.writes.values()];
    this.writes.clear();
    for (const write of writes) write.reject(new Error(LOST_WRITE));
    for (const settle of [...this.actions.values()]) settle({ ok: false, reason: NOT_CONNECTED });
  }

  private lost(host: HostLink): void {
    if (this.current !== host || this.stopped) return;
    this.current = null;
    this.dropPending();
    this.roleRequests = [];
    if (this.stage !== 'active') {
      this.node.finish({
        reason: 'failed', keepCopy: false,
        message: this.stage === 'waiting' ? 'The host is no longer there.' : 'The host was lost before the project was copied.',
      });
      return;
    }
    this.connection = 'reconnecting';
    this.node.stateChanged();
    void this.search();
  }

  private receive(host: HostLink, lane: Lane, bytes: Buffer): void {
    if (this.current !== host || this.stopped) return;
    if (lane === LANE.control) this.control(host, readMessage(decodeHostControl, bytes));
    else if (!host.admitted) throw new Error('Not let in yet');
    else if (lane === LANE.project) this.project(host, readMessage(decodeHostProject, bytes));
    else if (this.watching) {
      const frame = decodeSessionStreamFrame({ view: bytes[0] === 0 ? 'program' : 'preview', data: Uint8Array.from(bytes.subarray(1)) }, context('frame'));
      this.node.emit('streamFrame', frame);
    }
  }

  private control(host: HostLink, message: HostControl): void {
    const { node } = this;
    if (!host.admitted && !['pong', 'declined', 'admitted', 'end'].includes(message.t)) throw new Error('Not let in yet');
    switch (message.t) {
      case 'pong':
        this.inStep(message.at);
        this.measureClock(host, message.at, message.now);
        break;
      case 'declined':
        node.finish({ reason: 'declined', message: null, keepCopy: false });
        break;
      case 'end':
        node.finish({ reason: 'ended-by-host', message: null, keepCopy: false });
        break;
      case 'admitted':
        this.adoptRoster(host, message.roster);
        host.admitted = true;
        // It is a host, however long it takes to send the project.
        this.waitingFor.clear();
        this.tried = null;
        host.awaitingSnapshot = message.resync;
        node.sessionName = message.sessionName;
        node.epoch = message.epoch;
        node.highestEpoch = Math.max(node.highestEpoch, message.epoch);
        node.followedAt = Math.max(node.followedAt + 1, Math.round(node.clock.now()));
        this.send({
          t: 'follows', epoch: message.epoch,
          ...signAllegiance(node.identity, node.sessionId, host.peer.id, message.epoch, node.followedAt),
        });
        this.resyncs = 0;
        if (this.stage === 'waiting') this.stage = 'copying';
        if (!message.resync) {
          this.isIn();
          this.inStep(host.openedAt);
        }
        if (this.watching) this.send({ t: 'watch', watching: true });
        node.stateChanged();
        break;
      case 'roster':
        this.adoptRoster(host, message.roster);
        node.stateChanged();
        break;
      case 'live':
        node.live = message.state;
        if (this.stage === 'active') node.emit('live', message.state);
        break;
      case 'stream':
        node.stream = message.state === null ? null : parseRemoteStudioState(message.state);
        if (this.stage === 'active') node.emit('stream', node.stream);
        break;
      case 'roleRequests':
        this.roleRequests = message.requests;
        node.stateChanged();
        break;
      case 'performResult':
        this.actions.get(message.id)?.(message.result);
        break;
      case 'moved': {
        // The host itself says so over its own connection. The next one still has to prove who it is.
        const roster = node.roster!;
        if (memberOf(roster, message.hostId)) {
          node.roster = { ...roster, hostId: message.hostId };
          node.hints.set(message.hostId, { address: message.address, port: message.port });
        }
        host.link.channel.destroy();
        break;
      }
    }
  }

  private adoptRoster(host: HostLink, roster: WireRoster): void {
    if (roster.hostId !== host.peer.id || memberOf(roster, this.node.identity.id)?.publicKey !== this.node.identity.publicKey) {
      throw new Error('This roster belongs to another session');
    }
    this.node.roster = roster;
    this.send({ t: 'rosterAck', revision: roster.revision });
  }

  private measureClock(host: HostLink, sentAt: number, hostNow: number): void {
    const now = this.node.clock.now();
    host.samples.push({ roundTrip: now - sentAt, offset: hostNow - (sentAt + now) / 2 });
    if (host.samples.length > CLOCK_SAMPLES) host.samples.shift();
    const { offset } = host.samples.reduce((best, sample) => (sample.roundTrip < best.roundTrip ? sample : best));
    if (Math.abs(offset - this.node.clockOffsetMs) < CLOCK_STEP_MS) return;
    this.node.clockOffsetMs = Math.round(offset);
    this.node.stateChanged();
  }

  // ─── Project ────────────────────────────────────────────────────────

  private project(host: HostLink, message: HostProject): void {
    switch (message.t) {
      case 'snapshot': {
        host.awaitingSnapshot = false;
        const { epoch, seq, changedAt, snapshot } = message;
        this.enqueue(() => this.open(host, { epoch, seq, kind: 'reset', snapshot }, changedAt));
        break;
      }
      case 'change':
        if (!host.awaitingSnapshot) this.enqueue(() => this.apply(host, message.change, message.changedAt));
        break;
      case 'written': {
        const write = this.writes.get(message.id);
        if (!write) break;
        write.answer = { seq: message.seq, result: message.result };
        // Behind the changes that arrived before it.
        this.enqueue(async () => this.settleWrites());
        break;
      }
      case 'refused':
        this.writes.get(message.id)?.reject(new Error(message.error));
        this.writes.delete(message.id);
        break;
    }
  }

  private enqueue(work: () => Promise<void>): void {
    this.queue = this.queue.then(work).catch((error: unknown) => {
      if (this.stopped) return;
      console.error('[Session] The project copy failed:', error);
      this.node.finish({ reason: 'failed', message: errorMessage(error), keepCopy: false });
    });
  }

  private async open(host: HostLink, change: Extract<SessionProjectChange, { kind: 'reset' }>, changedAt: number): Promise<void> {
    if (this.stopped) return;
    const { node } = this;
    const { epoch, seq, snapshot } = change;
    if (!this.applied) await this.options.beforeFirstCopy();
    else if (this.applied.hostId !== host.peer.id && host.isOlder) await this.options.keepCopy();
    if (this.stopped) return;
    await node.project.openCopy(node.sessionId, { epoch, seq }, snapshot);
    this.applied = { hostId: host.peer.id, epoch, seq };
    node.changedAt = changedAt;
    if (this.stopped) return;
    node.emit('project', change);
    const first = this.stage !== 'active';
    this.stage = 'active';
    if (this.current === host) {
      this.isIn();
      this.inStep(host.openedAt);
      this.send({ t: 'ready' });
    }
    node.stateChanged();
    if (first) {
      if (node.live) node.emit('live', node.live);
      node.emit('stream', node.stream ?? null);
      if (!this.current) void this.search();
    }
    this.settleWrites();
  }

  private async apply(host: HostLink, change: SessionProjectChange, changedAt: number): Promise<void> {
    const { applied } = this;
    if (this.stopped || !applied || applied.hostId !== host.peer.id) return;
    if (change.epoch === applied.epoch && change.seq <= applied.seq) return;
    if (change.epoch !== applied.epoch || change.seq !== applied.seq + 1) {
      this.resync(host);
      return;
    }
    try {
      await this.node.project.applyChange(change);
    } catch (error) {
      console.warn('[Session] A change could not be applied; copying the project again:', error);
      this.resync(host);
      return;
    }
    this.applied = { ...applied, seq: change.seq };
    this.node.changedAt = changedAt;
    this.resyncs = 0;
    if (this.stopped) return;
    this.node.emit('project', change);
    this.settleWrites();
  }

  private resync(host: HostLink): void {
    if (host.awaitingSnapshot || this.current !== host) return;
    this.resyncs += 1;
    if (this.resyncs > MAX_RESYNCS) throw new Error('The project could not be kept in step with the host.');
    host.awaitingSnapshot = true;
    this.send({ t: 'resync' });
  }

  private settleWrites(): void {
    for (const [id, write] of this.writes) {
      if (!write.answer || (write.answer.seq !== null && write.answer.seq > (this.applied?.seq ?? -1))) continue;
      this.writes.delete(id);
      write.resolve(write.answer);
    }
  }

  write(operation: string, values: unknown[]): Promise<SessionWriteResult> {
    // JSON would turn an argument that was left out into null.
    const args = [...values];
    while (args.length > 0 && args[args.length - 1] === undefined) args.pop();
    if (!this.isConnected || this.connection !== 'connected') return Promise.reject(new Error(NOT_CONNECTED));
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      this.writes.set(id, { resolve, reject, answer: null });
      this.current!.link.project({ t: 'write', id, operation, args });
    });
  }

  // ─── Requests to the host ───────────────────────────────────────────

  private act(message: (id: string) => MemberControl): Promise<SessionActionResult> {
    if (!this.isConnected || this.connection !== 'connected') return Promise.resolve({ ok: false, reason: NOT_CONNECTED });
    const { clock, timing } = this.node;
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const settle = (result: SessionActionResult) => {
        clock.clearTimeout(timer);
        this.actions.delete(id);
        resolve(result);
      };
      // The host has its own limit; this one is for an answer that never arrives.
      const timer = clock.setTimeout(() => settle({ ok: false, reason: 'The host did not answer.' }), timing.performTimeoutMs * 2);
      this.actions.set(id, settle);
      this.send(message(id));
    });
  }

  performLive(intent: SessionLiveIntent): Promise<SessionActionResult> {
    return this.act((id) => ({ t: 'live', id, intent }));
  }

  performStream(command: unknown): Promise<SessionActionResult> {
    return this.act((id) => ({ t: 'stream', id, command }));
  }

  requestRole(role: SessionRole): void {
    this.send({ t: 'requestRole', role });
  }

  replay(): void {
    if (this.stage === 'active' && this.node.live) this.node.emit('live', this.node.live);
  }

  watchStream(watching: boolean): void {
    this.watching = watching;
    if (watching && this.stage === 'active') this.node.emit('stream', this.node.stream ?? null);
    if (this.isConnected) this.send({ t: 'watch', watching });
  }

  // ─── Without a host ─────────────────────────────────────────────────

  async search(): Promise<void> {
    if (this.searching) return;
    this.searching = true;
    this.connection = 'reconnecting';
    this.node.stateChanged();
    try {
      await this.queue;
      while (!this.stopped && !this.current) {
        if (await this.searchOnce()) return;
        if (this.stopped || this.current) return;
        await this.pause();
      }
    } catch (error) {
      if (!this.stopped) this.node.finish({ reason: 'failed', message: errorMessage(error), keepCopy: true });
    } finally {
      this.searching = false;
      // The link may have come and gone while the last round was finishing.
      if (!this.stopped && !this.current && this.connection === 'reconnecting') void this.search();
    }
  }

  private pause(): Promise<void> {
    const { clock, timing } = this.node;
    return new Promise((resolve) => {
      const done = () => {
        clock.clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = clock.setTimeout(done, timing.retryMs);
      this.wake = done;
    });
  }

  /** True once there is nothing left to look for. */
  private async searchOnce(): Promise<boolean> {
    const { node } = this;
    const roster = node.roster!;
    this.checkAwake();
    const { staleSince } = this;
    const answers = new Map<string, Answer>();
    await Promise.all(roster.members.filter((member) => member.id !== node.identity.id).map(async (member) => {
      const answer = await askMember(node, member, false);
      if (answer) answers.set(member.id, answer);
    }));
    if (this.stopped) return true;
    // Answers from before a sleep say nothing about what has happened since.
    this.checkAwake();
    if (this.staleSince !== staleSince) return false;

    const proven = new Map([...answers].map(([id, { reply }]) => [id, followersOf({ ...node, roster }, id, reply)]));
    const said = new Map([...answers].map(([id, { reply }]) => [id, reply]));
    for (const id of node.passedOver) {
      if (!said.get(id)?.hosting) continue;
      if (isFollowed(said, id, proven.get(id)!, node.epoch)) node.passedOver.delete(id);
      else answers.delete(id);
    }
    for (const [id, { reply }] of answers) {
      if (reply.changedAt < node.changedAt) node.olderCopies.add(id);
      else if (reply.changedAt === node.changedAt) node.olderCopies.delete(id);
    }
    // This machine cannot host. Without somebody else who does, there is nothing it could go on with.
    const hasOtherHost = (without: string | null) => [...answers].some(([id, { reply }]) => id !== without && reply.hosting);
    const mayHost = memberOf(roster, node.identity.id)!.canHost;
    if (!mayHost && !hasOtherHost(null)) node.passedOver.clear();
    const waitFor = (id: string): void => {
      if (!this.waitingFor.has(id)) this.waitingFor.set(id, node.clock.now());
      this.tried = {
        id, epoch: said.get(id)!.epoch, followed: isFollowed(said, id, proven.get(id)!, node.epoch), canGoOn: mayHost || hasOtherHost(id),
        newerCopies: [...answers].filter(([other, { reply }]) => other !== id && !reply.hosting && reply.changedAt > node.changedAt).map(([other]) => other),
      };
    };
    const tryHost = (id: string): Promise<boolean> => {
      waitFor(id);
      return this.dial(answers.get(id)!.peer);
    };
    for (const id of this.waitingFor.keys()) if (!answers.get(id)?.reply.hosting) this.waitingFor.delete(id);

    const returned = answers.get(roster.hostId);
    if (returned?.reply.hosting && returned.reply.known && !returned.reply.doubted) return tryHost(roster.hostId);

    const replies = new Map<string, ProbeReply>([...answers].map(([id, { reply }]) => (
      [id, { ...reply, online: 1 + proven.get(id)!.size }]
    )));
    const recently = node.clock.now() - node.timing.dialTimeoutMs - node.timing.retryMs * 2;
    const searching = new Set([...node.searching].filter(([, at]) => at >= recently).map(([id]) => id));
    const view = { selfId: node.identity.id, roster, epoch: node.epoch, stale: this.isStale, changedAt: node.changedAt, replies, searching, hasChosen: this.hasChosen, gaveWayTo: node.gaveWayTo };
    // Another operator may have chosen the same, so whoever is first in line goes first and the rest find them hosting.
    const insists = this.choseAt !== null && node.clock.now() - this.choseAt >= node.timing.lostMs * placeInLine(view);
    const decision = decideFailover({ ...view, insists });
    switch (decision.kind) {
      case 'follow': {
        const { reply } = answers.get(decision.hostId)!;
        // Somebody may be taking over this very moment, after giving an answer that says nothing about it. Ask everyone again.
        this.hostWasDoubted = reply.doubted && !this.hostWasDoubted;
        return this.hostWasDoubted ? false : tryHost(decision.hostId);
      }
      case 'forgotten':
        node.finish({ reason: 'host-lost', message: 'Another machine is hosting now. Ask to join again.', keepCopy: true });
        return true;
      case 'promote':
        // Without a copy there is nothing to host, unless this machine still has the project it hosted before.
        if (!this.applied && !this.options.wasHost) return false;
        if (this.hasChosen && await this.isSomebodyHosting([...answers].filter(([, { reply }]) => !reply.hosting).map(([id]) => id))) return false;
        if (this.stopped) return true;
        this.connection = 'taking-over';
        node.stateChanged();
        this.stop();
        this.options.takeOver(new Set(answers.keys()));
        return true;
      case 'wait': {
        // Somebody else disputes a member that says it hosts, which leaves this machine without a host just the same.
        const claimed = [...answers].filter(([, { reply }]) => reply.hosting).sort(([, a], [, b]) => b.reply.epoch - a.reply.epoch)[0];
        if (claimed) waitFor(claimed[0]);
        return false;
      }
    }
  }

  /** A round takes seconds when a machine is off, in which another operator who chose the same can have taken over. `ids` did not host then. */
  private async isSomebodyHosting(ids: string[]): Promise<boolean> {
    const replies = await Promise.all(ids.map((id) => askMember(this.node, memberOf(this.node.roster!, id)!, false)));
    return replies.some((answer) => answer?.reply.hosting);
  }

  private async dial(peer: Peer): Promise<boolean> {
    const { staleSince } = this;
    try {
      const opened = await this.node.client.openChannel(peer);
      this.checkAwake();
      if (this.staleSince !== staleSince) {
        opened.socket.destroy();
        return false;
      }
      this.attach(peer, opened);
      return true;
    } catch {
      return false;
    }
  }
}
