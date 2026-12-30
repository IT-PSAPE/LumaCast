import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  applyPatch,
  createEmptyPatch,
  type AppSnapshot,
  type SessionEventPayloads,
  type SessionLiveState,
  type SessionProjectChange,
  type SessionRole,
  type SessionState,
  type SnapshotPatch,
} from '@lumacast/protocol';
import type { SessionPeer, SessionProjectPort, SessionProjectPosition, SessionWriteResult } from '../../../apps/cast/main/session/ports';
import { createSessionService } from '../../../apps/cast/main/session/service';
import type { SessionDiscoveryTransport, SessionService, SessionTiming } from '../../../apps/cast/main/session/service-contract';

export const FAST: SessionTiming = {
  beaconMs: 40, listingExpiryMs: 400, heartbeatMs: 40, lostMs: 400, retryMs: 40, dialTimeoutMs: 500,
  performTimeoutMs: 250, rosterAckMs: 250, joinAnswerMs: 10_000, mirrorRetryMs: 80,
};

export async function until<T>(what: string, check: () => T | null | undefined | false, ms = 6_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function emptySnapshot(): AppSnapshot {
  return {
    presentations: [], lyrics: [], slides: [], slideElements: [], mediaAssets: [], overlays: [], presentationThemes: [], lyricThemes: [],
    overlayThemes: [], stages: [], playlists: [], playlistEntries: [], cues: [], automations: [], triggerBindings: [],
    playbackSchedules: [], slideTags: [], timers: [],
  };
}

type Row = AppSnapshot['playlists'][number];
export const row = (id: string, name: string): Row => ({ id, name }) as unknown as Row;

export const sha = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');

/** An in-memory project with the behaviour `ports.ts` asks for. */
export class FakeProject implements SessionProjectPort {
  library = emptySnapshot();
  /** `closed` is after the old project has been put away and before the next one is open. */
  mode: 'library' | 'hosting' | 'copy' | 'closed' = 'library';
  private hostedSession: string | null = null;
  position: SessionProjectPosition = { epoch: 0, seq: 0 };
  copy: AppSnapshot | null = null;
  kept: { id: string; name: string }[] = [];
  peers: SessionPeer[] = [];
  guard: { live: SessionLiveState | null; selfOwnsShow: boolean } | null = null;
  snapshots = 0;
  /** Extra rows sent only in snapshots, to make them large. */
  ballast: Row[] = [];
  holdWrites: Promise<void> = Promise.resolve();
  dropNextApply = false;
  holdPromotion: Promise<void> = Promise.resolve();
  holdExport: Promise<void> = Promise.resolve();
  holdClose: Promise<void> = Promise.resolve();
  missing: string[] = [];
  readonly mediaDirectory: string;
  private readonly listeners = new Set<(change: SessionProjectChange) => void>();

  constructor(directory: string) {
    this.mediaDirectory = path.join(directory, 'media');
    fs.mkdirSync(this.mediaDirectory, { recursive: true });
  }

  get current(): AppSnapshot {
    return this.copy ?? this.library;
  }

  names(): string[] {
    return this.current.playlists.map((entry) => entry.name);
  }

  /** A host that gave way and never got a copy still has its project open, and may host it again. */
  private hostAgain(epoch: number): void {
    if (epoch <= this.position.epoch) throw new Error('A session is already open.');
    this.position = { ...this.position, epoch };
  }

  async beginHosting(sessionId: string, epoch: number): Promise<void> {
    if (this.mode === 'hosting' && !this.copy && this.hostedSession === sessionId) {
      this.hostAgain(epoch);
      return;
    }
    if (this.mode !== 'library') throw new Error('A session is already open.');
    this.mode = 'hosting';
    this.hostedSession = sessionId;
    this.position = { epoch, seq: 0 };
  }

  async exportSnapshot() {
    if (this.mode !== 'hosting') throw new Error('This machine is not hosting a session.');
    await this.holdExport;
    this.snapshots += 1;
    const snapshot = { ...this.current, playlistEntries: this.ballast as unknown as AppSnapshot['playlistEntries'] };
    return { ...this.position, snapshot };
  }

  commit(patch: Omit<SnapshotPatch, 'version'>): number {
    const seq = this.position.seq + 1;
    this.position = { ...this.position, seq };
    const numbered = { ...patch, version: seq };
    if (this.copy) this.copy = applyPatch(this.copy, numbered);
    else this.library = applyPatch(this.library, numbered);
    for (const listener of this.listeners) listener({ epoch: this.position.epoch, seq, kind: 'patch', patch: numbered });
    return seq;
  }

  add(id: string, name: string): number {
    return this.commit({ ...createEmptyPatch(0), upserts: { playlists: [row(id, name)] } });
  }

  async executeForPeer(operation: string, args: unknown[], peer: SessionPeer): Promise<SessionWriteResult> {
    if (this.mode !== 'hosting') throw new Error('This machine is not hosting a session.');
    await this.holdWrites;
    this.peers.push(peer);
    if (operation === 'read') return { seq: null, result: args };
    if (operation !== 'add') throw new Error('A peer may not do that.');
    const [id, name] = args as [string, string];
    return { seq: this.add(id, name), result: { id } };
  }

  onChange(listener: (change: SessionProjectChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setLiveGuard(guard: { live: SessionLiveState | null; selfOwnsShow: boolean }): void {
    this.guard = guard;
  }

  async openCopy(_sessionId: string, position: SessionProjectPosition, snapshot: AppSnapshot): Promise<void> {
    this.mode = 'copy';
    this.copy = snapshot;
    this.position = position;
  }

  async applyChange(change: SessionProjectChange): Promise<void> {
    if (this.dropNextApply) {
      this.dropNextApply = false;
      throw new Error('gap');
    }
    if (change.epoch !== this.position.epoch || change.seq !== this.position.seq + 1) throw new Error('gap');
    this.copy = change.kind === 'reset' ? change.snapshot : applyPatch(this.copy!, change.patch);
    this.position = { epoch: change.epoch, seq: change.seq };
  }

  async promote(epoch: number): Promise<void> {
    await this.holdPromotion;
    if (!this.copy) throw new Error('This machine has no session copy to host.');
    if (this.mode === 'hosting') {
      this.hostAgain(epoch);
      return;
    }
    this.mode = 'hosting';
    this.position = { epoch, seq: this.position.seq };
  }

  async close({ keep }: { keep: boolean }): Promise<void> {
    if (keep && this.copy) this.kept.unshift({ id: `copy-${this.kept.length + 1}`, name: 'Session copy' });
    this.copy = null;
    this.mode = 'closed';
    await this.holdClose;
    this.mode = 'library';
  }

  async keptCopies() { return this.kept; }
  async saveCopy(): Promise<boolean> { return true; }
  async discardCopy(id: string): Promise<void> { this.kept = this.kept.filter((entry) => entry.id !== id); }

  async missingMedia(): Promise<string[]> {
    return this.missing.filter((name) => !fs.existsSync(path.join(this.mediaDirectory, name)));
  }

  async libraryFile(fileName: string): Promise<string | null> {
    const file = path.join(this.mediaDirectory, fileName);
    return fs.existsSync(file) ? file : null;
  }

  async receiveMedia(fileName: string, body: AsyncIterable<Uint8Array>, limitBytes: number): Promise<void> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of body) {
      bytes += chunk.length;
      if (bytes > limitBytes) throw new Error('too large');
      chunks.push(chunk);
    }
    const content = Buffer.concat(chunks);
    if (sha(content) !== fileName.slice(0, 64)) throw new Error('wrong hash');
    fs.writeFileSync(path.join(this.mediaDirectory, fileName), content);
  }

  addFile(content: Uint8Array): string {
    const name = `${sha(content)}.bin`;
    fs.writeFileSync(path.join(this.mediaDirectory, name), content);
    return name;
  }
}

type SessionEvent = { [K in keyof SessionEventPayloads]: { event: K; payload: SessionEventPayloads[K] } }[keyof SessionEventPayloads];
export type ActiveState = Extract<SessionState, { phase: 'active' }>;

export interface TestNode {
  name: string;
  port: number;
  directory: string;
  service: SessionService;
  project: FakeProject;
  events: SessionEvent[];
  readonly state: SessionState;
  readonly active: ActiveState;
  readonly id: string;
  payloads<K extends keyof SessionEventPayloads>(event: K): SessionEventPayloads[K][];
}

/** Several machines in one process, with cables that can be pulled. */
export class TestNetwork {
  readonly nodes: TestNode[] = [];
  private readonly receivers = new Map<TestNode, (data: Uint8Array, address: string) => void>();
  private readonly cut = new Set<string>();
  private readonly held = new Map<TestNode, (() => void)[]>();
  /** Ports that belong to no node but can be reached, for machines a test plays itself. */
  readonly outsiders = new Set<number>();
  private readonly deaf = new Set<TestNode>();
  /** Which announcements never arrive. */
  isLost: (data: Uint8Array) => boolean = () => false;
  private readonly sockets: { from: TestNode; to: TestNode; socket: net.Socket }[] = [];
  /** Everything ever announced, for replaying. */
  readonly beacons: { from: TestNode; data: Uint8Array }[] = [];

  async node(name: string, options: { broadcasting?: () => boolean; timing?: Partial<SessionTiming>; maxUploadBytes?: number; clockOffsetMs?: number; port?: number } = {}): Promise<TestNode> {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-net-'));
    const project = new FakeProject(directory);
    const events: SessionEvent[] = [];
    const discovery: SessionDiscoveryTransport = {
      listen: (onMessage) => { this.receivers.set(node, onMessage); },
      send: (data) => {
        this.beacons.push({ from: node, data });
        for (const [receiver, receive] of this.receivers) {
          if (receiver !== node && !this.isCut(node, receiver) && !this.isLost(data)) this.deliver(receiver, () => receive(data, '127.0.0.1'));
        }
      },
      close: () => { this.receivers.delete(node); },
    };
    // Let the OS allocate the first port atomically. Like the app, prefer the same endpoint on restart.
    let preferredPort = options.port ?? 0;
    const service = createSessionService({
      userDataPath: directory, project, discovery, bindAddress: '127.0.0.1',
      get port() { return preferredPort; },
      onPortChange: (port) => {
        node.port = port;
        if (port) preferredPort = port;
      },
      onEvent: (event, payload) => { events.push({ event, payload } as SessionEvent); },
      isBroadcasting: options.broadcasting ?? (() => false),
      localAddresses: () => ['127.0.0.1'],
      connect: (target) => this.connect(node, target),
      timing: { ...FAST, ...options.timing },
      clock: {
        now: () => Date.now() + (options.clockOffsetMs ?? 0),
        setTimeout: (callback, ms) => setTimeout(() => this.fire(node, callback), ms),
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      },
      ...(options.maxUploadBytes === undefined ? {} : { maxUploadBytes: options.maxUploadBytes }),
    });
    const node: TestNode = {
      name, port: 0, directory, service, project, events,
      get state() { return service.getState(); },
      get active() {
        const state = service.getState();
        if (state.phase !== 'active') throw new Error(`${name} is ${JSON.stringify(state)}`);
        return state;
      },
      get id() { return this.active.selfId; },
      payloads: (event) => events.filter((entry) => entry.event === event).map((entry) => entry.payload) as never,
    };
    service.setName({ name });
    this.nodes.push(node);
    return node;
  }

  /** What anybody on the network could send. */
  inject(to: TestNode, data: Uint8Array, address = '127.0.0.1'): void {
    this.deliver(to, () => this.receivers.get(to)?.(data, address));
  }

  private key(a: TestNode, b: TestNode): string {
    return [a.name, b.name].sort().join('|');
  }

  protected isCut(a: TestNode, b: TestNode): boolean {
    return this.cut.has(this.key(a, b));
  }

  protected deliver(_to: TestNode, run: () => void): void {
    run();
  }

  protected connect(from: TestNode, port: number): net.Socket {
    const to = this.nodes.find((node) => node.port === port);
    if (!to && this.outsiders.has(port)) return net.connect(port, '127.0.0.1');
    if (!to || this.isCut(from, to) || this.deaf.has(to)) {
      const socket = new net.Socket();
      setImmediate(() => socket.destroy(new Error('unreachable')));
      return socket;
    }
    const socket = net.connect(port, '127.0.0.1');
    this.sockets.push({ from, to, socket });
    return socket;
  }

  /** Pulls the cable between every machine in one group and every machine in the other. */
  split(left: TestNode[], right: TestNode[]): void {
    for (const a of left) for (const b of right) this.cut.add(this.key(a, b));
    for (const { from, to, socket } of this.sockets) if (this.isCut(from, to)) socket.destroy();
  }

  heal(): void {
    this.cut.clear();
  }

  /** The machine loses power. */
  kill(node: TestNode): void {
    this.split([node], this.nodes.filter((other) => other !== node));
  }

  /** Every machine stands still. */
  holdUp(ms: number): void {
    const end = Date.now() + ms;
    while (Date.now() < end);
  }

  /** No timer of this machine fires until it is released. */
  protected hold(node: TestNode): void {
    this.held.set(node, []);
  }

  protected release(node: TestNode): void {
    const late = this.held.get(node) ?? [];
    this.held.delete(node);
    for (const callback of late) callback();
  }

  private fire(node: TestNode, callback: () => void): void {
    const late = this.held.get(node);
    if (late) late.push(callback);
    else callback();
  }

  /** A firewall: the machine can call out, but nobody can call it. */
  blockIncoming(node: TestNode): void {
    this.deaf.add(node);
  }

  /** The connection stays open but nothing arrives any more. */
  freeze(from: TestNode, to: TestNode): void {
    for (const entry of this.sockets) if (entry.from === from && entry.to === to) entry.socket.pause();
  }

  async close(): Promise<void> {
    await Promise.all(this.nodes.map((node) => node.service.dispose()));
    for (const node of this.nodes) fs.rmSync(node.directory, { recursive: true, force: true });
  }
}

/**
 * Machines that can sleep. A sleeper hears nothing, not even that its connections have been closed, and
 * finds out when it wakes; the others only notice its silence. Every connection goes through a relay for that.
 */
export class SleepyNetwork extends TestNetwork {
  private readonly relays = new Map<TestNode, net.Server>();
  private readonly pairs: { to: TestNode; near: net.Socket; far: net.Socket }[] = [];
  private readonly dialers = new Map<number, TestNode>();
  private readonly dialed: { from: TestNode; to: TestNode; socket: net.Socket }[] = [];
  private readonly sleeping = new Map<TestNode, (() => void)[]>();

  override async node(...input: Parameters<TestNetwork['node']>): Promise<TestNode> {
    const node = await super.node(...input);
    const relay = net.createServer((near) => {
      const far = net.connect(node.port, '127.0.0.1');
      this.pairs.push({ to: node, near, far });
      for (const socket of [near, far]) socket.on('error', () => undefined);
      this.whenAwake(node, () => {
        near.pipe(far);
        far.pipe(near);
      });
      near.on('close', () => { if (!this.sleeping.has(node)) far.destroy(); });
      far.on('close', () => this.whenAwake(this.dialers.get(near.remotePort ?? 0), () => near.destroy()));
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    this.relays.set(node, relay);
    return node;
  }

  private whenAwake(node: TestNode | undefined, run: () => void): void {
    const later = node && this.sleeping.get(node);
    if (later) later.push(run);
    else run();
  }

  protected override connect(from: TestNode, port: number): net.Socket {
    const to = this.nodes.find((node) => node.port === port);
    if (!to || this.isCut(from, to)) return super.connect(from, port);
    const socket = net.connect((this.relays.get(to)!.address() as net.AddressInfo).port, '127.0.0.1');
    socket.once('connect', () => this.dialers.set(socket.localPort!, from));
    this.dialed.push({ from, to, socket });
    return socket;
  }

  override split(left: TestNode[], right: TestNode[]): void {
    super.split(left, right);
    // From the caller's end, so that a connection still being made is cut as well.
    for (const { from, to, socket } of this.dialed) if (this.isCut(from, to)) socket.destroy();
  }

  protected override deliver(to: TestNode, run: () => void): void {
    this.whenAwake(to, run);
  }

  /** The program is stopped, but its machine still takes connections and keeps what arrives. */
  stop(node: TestNode): void {
    this.sleeping.set(node, []);
    this.hold(node);
    for (const { to, near, far } of this.pairs) {
      if (near.destroyed || far.destroyed || (to !== node && this.dialers.get(near.remotePort ?? 0) !== node)) continue;
      near.unpipe(far);
      far.unpipe(near);
      this.whenAwake(node, () => {
        if (near.destroyed) far.destroy();
        near.pipe(far);
        far.pipe(near);
      });
    }
  }

  async resume(node: TestNode, first: 'timers' | 'network'): Promise<void> {
    const later = this.sleeping.get(node) ?? [];
    this.sleeping.delete(node);
    if (first === 'timers') this.release(node);
    for (const run of later) run();
    if (first === 'timers') return;
    await pause(10);
    this.release(node);
  }

  sleep(node: TestNode): void {
    this.sleeping.set(node, []);
    this.hold(node);
    super.split([node], this.nodes.filter((other) => other !== node));
    for (const { to, near, far } of this.pairs) {
      const from = this.dialers.get(near.remotePort ?? 0);
      if (far.destroyed || (to !== node && from !== node)) continue;
      near.unpipe(far);
      far.unpipe(near);
      if (to === node) {
        // Whatever the sleeper writes once it wakes is answered by a machine that no longer knows the connection.
        far.on('data', () => this.whenAwake(node, () => far.resetAndDestroy())).resume();
      }
    }
  }

  wake(node: TestNode): void {
    const later = this.sleeping.get(node) ?? [];
    this.sleeping.delete(node);
    this.heal();
    for (const run of later) run();
    this.release(node);
  }

  /** Once the others have given it up: that its connections are gone is noticed before anything else, timers included. */
  async wakeToFailedConnections(node: TestNode): Promise<void> {
    for (const { to, far } of this.pairs) if (to === node) far.resetAndDestroy();
    await pause(10);
    this.wake(node);
  }

  override async close(): Promise<void> {
    for (const node of [...this.sleeping.keys()]) this.wake(node);
    await super.close();
    for (const relay of this.relays.values()) relay.close();
  }
}

export async function host(node: TestNode): Promise<TestNode> {
  await node.service.start({ name: 'Sunday' });
  return node;
}

export async function askToJoin(node: TestNode, from: TestNode): Promise<{ requestId: string; code: string }> {
  node.service.discover();
  const hostName = from.name;
  const listing = await until(`${node.name} sees the session`, () => {
    const { state } = node;
    return state.phase === 'off' && state.listings.find((entry) => entry.hostName === hostName);
  });
  await node.service.join({ listingId: listing.id });
  const { code } = node.state as Extract<SessionState, { phase: 'joining' }>;
  const request = await until(`${from.name} is asked`, () => from.active.joinRequests.find((entry) => entry.name === node.name));
  return { requestId: request.id, code: code! };
}

export async function join(node: TestNode, from: TestNode, roles: SessionRole[] = []): Promise<TestNode> {
  // A busy machine can stall every member for longer than FAST allows. The host then doubts its place and lets nobody in for a moment.
  const deadline = Date.now() + 6_000;
  const ask = (): ReturnType<typeof askToJoin> => askToJoin(node, from).catch(async (error: unknown) => {
    if (!String(error).includes('The host is reconnecting') || Date.now() > deadline) throw error;
    await pause(50);
    return ask();
  });
  const { requestId } = await ask();
  await from.service.answerJoin({ requestId, accept: true, roles });
  await until(`${node.name} is in`, () => node.state.phase === 'active' && node.state.connection === 'connected');
  await until(`${node.name} has its roles`, () => roles.every((role) => node.active.roster.owners[role] === node.id));
  return node;
}

export function isHosting(node: TestNode): boolean {
  return node.state.phase === 'active' && node.state.roster.hostId === node.state.selfId;
}

export function follows(node: TestNode, other: TestNode): boolean {
  return node.state.phase === 'active' && node.state.connection === 'connected' && node.state.roster.hostId === other.id && node !== other;
}

export function onlineNames(node: TestNode): string[] {
  return node.active.roster.members.filter((member) => member.online).map((member) => member.name).sort();
}

export function liveState(contentSeq = 0): SessionLiveState {
  const transport = { assetId: null, playing: false, loop: false, muted: false, volume: 1, positionSeconds: 0, sampledAtMs: 0 };
  return {
    contentSeq, slide: null, contentVisible: true, mediaAssetId: null, overlayMode: 'single', overlays: [], stageId: null, stageMessage: null,
    audio: transport, video: transport, timers: {}, activeSyncKind: null, scheduleSuspended: false, automationRuns: [],
  };
}
