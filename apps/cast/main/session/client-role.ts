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
import { askMember, errorMessage, followersOf, type Answer, type SessionNode } from './node';
import type { OpenedChannel, Peer } from './node-client';
import type { SessionWriteResult } from './ports';
import { decideFailover, memberOf } from './roster';
import { LANE, type Lane } from './secure-channel';
import {
  context, decodeHostControl, decodeHostProject, readMessage,
  type HeldPosition, type HostControl, type HostProject, type MemberControl, type ProbeReply, type WireRoster,
} from './wire';

const CLOCK_SAMPLES = 8;
/** Smaller corrections than this would only make the renderer redraw. */
const CLOCK_STEP_MS = 10;
const MAX_RESYNCS = 3;
/**
 * In times `lostMs`: how long a host that nobody is known to follow may go without letting this machine in. One that
 * is still opening its project turns everybody away as well, so this is far longer than that takes.
 */
const HOST_PATIENCE = 8;
const HOST_IGNORED = 3;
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
  /** Members that say they host but have not let this machine in: since when, and until when they are not believed. */
  private readonly failedHosts = new Map<string, { since: number; ignoredUntil: number }>();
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
      takeOver(reachable: ReadonlySet<string>): void;
    },
  ) {
    this.stage = options.wasHost ? 'active' : 'waiting';
    this.isStale = options.wasHost;
    this.awakeAt = this.staleSince = node.clock.now();
    this.stopTicking = startTicking(node.clock, node.timing.heartbeatMs, (now, stalled) => {
      this.checkAwake();
      const host = this.current;
      if (!host) return;
      if (stalled) host.link.lastHeardAt = now;
      // A joiner waits for an answer from the operator, a member that comes back only for the host itself.
      const isKeptOut = this.stage === 'active' && !host.admitted && now - host.openedAt > node.timing.lostMs * HOST_PATIENCE;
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
      this.failedHosts.clear();
    }
    this.awakeAt = now;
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
    const host: HostLink = { link, peer, awaitingSnapshot: false, admitted: false, openedAt: clock.now(), samples: [] };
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
    if (!host.admitted) this.hostFailed(host.peer.id, host.openedAt);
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
        this.failedHosts.clear();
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
          this.connection = 'connected';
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
    if (this.stopped) return;
    await node.project.openCopy(node.sessionId, { epoch, seq }, snapshot);
    this.applied = { hostId: host.peer.id, epoch, seq };
    node.changedAt = changedAt;
    if (this.stopped) return;
    node.emit('project', change);
    const first = this.stage !== 'active';
    this.stage = 'active';
    if (this.current === host) {
      this.connection = 'connected';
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

    const returned = answers.get(roster.hostId);
    if (returned?.reply.hosting && returned.reply.known && !returned.reply.doubted) return this.dial(returned.peer);

    const replies = new Map<string, ProbeReply>([...answers].map(([id, { reply }]) => (
      [id, { ...reply, online: 1 + followersOf({ ...node, roster }, id, reply).size }]
    )));
    for (const id of this.failedHosts.keys()) if (!replies.get(id)?.hosting) this.failedHosts.delete(id);
    // Otherwise machines that all slept, so that none of them can dispute it, would try the same one for ever.
    const ignored = [...this.failedHosts].filter(([id, { ignoredUntil }]) => (
      id !== roster.hostId && replies.get(id)!.online === 1 && node.clock.now() < ignoredUntil
    ));
    // With nobody else there, this machine would host alone and then give way to it again.
    if (replies.size > ignored.length) for (const [id] of ignored) replies.delete(id);
    const recently = node.clock.now() - node.timing.dialTimeoutMs - node.timing.retryMs * 2;
    const searching = new Set([...node.searching].filter(([, at]) => at >= recently).map(([id]) => id));
    const decision = decideFailover({ selfId: node.identity.id, roster, epoch: node.epoch, stale: this.isStale, changedAt: node.changedAt, replies, searching });
    switch (decision.kind) {
      case 'follow': {
        const { reply, peer } = answers.get(decision.hostId)!;
        // Somebody may be taking over this very moment, after giving an answer that says nothing about it. Ask everyone again.
        this.hostWasDoubted = reply.doubted && !this.hostWasDoubted;
        return this.hostWasDoubted ? false : this.dial(peer);
      }
      case 'forgotten':
        node.finish({ reason: 'host-lost', message: 'Another machine is hosting now. Ask to join again.', keepCopy: true });
        return true;
      case 'promote':
        // Without a copy there is nothing to host, unless this machine still has the project it hosted before.
        if (!this.applied && !this.options.wasHost) return false;
        this.connection = 'taking-over';
        node.stateChanged();
        this.stop();
        this.options.takeOver(new Set(answers.keys()));
        return true;
      case 'wait':
        return false;
    }
  }

  private async dial(peer: Peer): Promise<boolean> {
    const { staleSince } = this;
    const askedAt = this.node.clock.now();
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
      this.hostFailed(peer.id, askedAt);
      return false;
    }
  }

  /** It is tried again later, because it may only have been busy. */
  private hostFailed(id: string, triedAt: number): void {
    const { clock, timing } = this.node;
    const now = clock.now();
    const since = this.failedHosts.get(id)?.since ?? triedAt;
    this.failedHosts.set(id, { since, ignoredUntil: now - since < timing.lostMs * HOST_PATIENCE ? 0 : now + timing.lostMs * HOST_IGNORED });
  }
}
