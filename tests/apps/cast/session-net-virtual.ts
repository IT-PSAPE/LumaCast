import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';
import { sign, type ChannelKeys } from '../../../apps/cast/main/session/identity';
import type { NodeClientOptions, OpenedChannel, Peer } from '../../../apps/cast/main/session/node-client';
import type { NodeServerOptions } from '../../../apps/cast/main/session/node-server';
import type { SessionClock, SessionDiscoveryTransport } from '../../../apps/cast/main/session/service-contract';
import type { ProbeReply, SignedText } from '../../../apps/cast/main/session/wire';

// Machines and a network that exist only in memory, on a clock that jumps from one event to the next.
// The same seed always gives the same run. Replaces node-client and node-server, so nothing here may import the service.

export type Random = () => number;

export function randomFrom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

interface Task { at: number; order: number; run: () => void; cancelled: boolean }
interface Timer { due: number; run: () => void; task: Task }
/** Something on its way that waits for as long as the two machines cannot reach each other. */
interface Parcel { from: VirtualMachine; to: VirtualMachine; run: () => void; isWanted: () => boolean; task: Task | null }

export class VirtualNetwork {
  /** The mocked client and server are created by the service, so they find their network here. */
  static current: VirtualNetwork;
  now = 1_800_000_000_000;
  readonly machines: VirtualMachine[] = [];
  /** Ids of members on 0.6.2, which cannot be told that somebody went on without them. */
  readonly olderVersion = new Set<string>();
  private readonly tasks: Task[] = [];
  private readonly parcels = new Set<Parcel>();
  private readonly pipes = new Set<Pipe>();
  private readonly cuts = new Set<string>();
  private order = 0;
  /** Share of announcements that get lost. */
  loss = 0;

  constructor(readonly random: Random) {
    VirtualNetwork.current = this;
  }

  machine(name: string, clockSkewMs = 0): VirtualMachine {
    const machine = new VirtualMachine(this, name, `10.0.0.${this.machines.length + 1}`, clockSkewMs);
    this.machines.push(machine);
    return machine;
  }

  after(ms: number, run: () => void): Task {
    const task = { at: this.now + Math.max(0, ms), order: this.order += 1, run, cancelled: false };
    let index = this.tasks.length;
    while (index > 0 && this.tasks[index - 1]!.at > task.at) index -= 1;
    this.tasks.splice(index, 0, task);
    return task;
  }

  /** Lets time pass, one event after another, each with everything that follows from it at once. */
  async pass(ms: number): Promise<void> {
    const end = this.now + ms;
    await settled();
    while (this.tasks.length > 0 && this.tasks[0]!.at <= end) {
      const task = this.tasks.shift()!;
      if (task.cancelled) continue;
      this.now = task.at;
      task.run();
      await settled();
    }
    this.now = end;
  }

  async until(what: string, check: () => boolean, ms = 60_000): Promise<void> {
    for (let waited = 0; !check(); waited += 100) {
      if (waited >= ms) throw new Error(`Timed out waiting until ${what}`);
      await this.pass(100);
    }
  }

  latency(): number {
    return 1 + this.random() * 4;
  }

  private key(a: VirtualMachine, b: VirtualMachine): string {
    return [a.name, b.name].sort().join('|');
  }

  isCut(a: VirtualMachine, b: VirtualMachine): boolean {
    return this.cuts.has(this.key(a, b));
  }

  /** A machine that is only held up still has an operating system that takes what arrives. */
  reaches(from: VirtualMachine, to: VirtualMachine): boolean {
    return !this.isCut(from, to) && from.condition !== 'asleep' && to.condition !== 'asleep';
  }

  /** Without a word to anybody, as when a cable is pulled further away. */
  cut(a: VirtualMachine, b: VirtualMachine): void {
    this.cuts.add(this.key(a, b));
  }

  restore(a: VirtualMachine, b: VirtualMachine): void {
    this.cuts.delete(this.key(a, b));
    this.changed();
  }

  restoreAll(): void {
    this.cuts.clear();
    this.changed();
  }

  changed(): void {
    for (const parcel of [...this.parcels]) this.carry(parcel);
    for (const pipe of [...this.pipes]) pipe.pump();
  }

  send(from: VirtualMachine, to: VirtualMachine, run: () => void, isWanted: () => boolean = () => true): void {
    const parcel: Parcel = { from, to, run, isWanted, task: null };
    this.parcels.add(parcel);
    this.carry(parcel);
  }

  private carry(parcel: Parcel): void {
    if (!parcel.isWanted()) this.parcels.delete(parcel);
    else if (parcel.task === null && this.reaches(parcel.from, parcel.to)) {
      parcel.task = this.after(this.latency(), () => {
        parcel.task = null;
        if (!this.reaches(parcel.from, parcel.to)) return;
        this.parcels.delete(parcel);
        parcel.to.deliver(parcel.run);
      });
    }
  }

  connect(a: VirtualMachine, b: VirtualMachine): [VirtualSocket, VirtualSocket] {
    const near = new VirtualSocket(this, a);
    const far = new VirtualSocket(this, b);
    near.pipe = new Pipe(this, near, far);
    far.pipe = new Pipe(this, far, near);
    this.pipes.add(near.pipe).add(far.pipe);
    return [near, far];
  }

  forget(pipe: Pipe): void {
    this.pipes.delete(pipe);
  }

  discovery(machine: VirtualMachine): SessionDiscoveryTransport {
    return {
      listen: (onMessage) => { machine.onDatagram = onMessage; },
      send: (data) => {
        for (const other of this.machines) {
          if (other === machine || !this.reaches(machine, other) || this.random() < this.loss) continue;
          this.after(this.latency(), () => {
            if (this.reaches(machine, other)) other.deliver(() => other.onDatagram?.(data, machine.address));
          });
        }
      },
      close: () => { machine.onDatagram = null; },
    };
  }
}

function settled(): Promise<void> {
  return new Promise((resolve) => { setImmediate(resolve); });
}

export class VirtualMachine {
  condition: 'awake' | 'held-up' | 'asleep' = 'awake';
  server: VirtualServer | null = null;
  onDatagram: ((data: Uint8Array, address: string) => void) | null = null;
  readonly clock: SessionClock;
  private readonly timers = new Set<Timer>();
  private readonly waiting: (() => void)[] = [];
  /** When it last stopped, or went on. */
  since = 0;

  constructor(readonly network: VirtualNetwork, readonly name: string, readonly address: string, skewMs: number) {
    this.clock = {
      now: () => network.now + skewMs,
      setTimeout: (run, ms) => this.start(run, ms),
      clearTimeout: (timer) => {
        if (!timer) return;
        this.timers.delete(timer as Timer);
        (timer as Timer).task.cancelled = true;
      },
    };
  }

  private start(run: () => void, ms: number): Timer {
    const timer: Timer = { due: this.network.now + ms, run, task: this.network.after(ms, () => this.fire(timer)) };
    this.timers.add(timer);
    return timer;
  }

  private fire(timer: Timer): void {
    if (this.condition !== 'awake' || !this.timers.delete(timer)) return;
    timer.run();
  }

  deliver(run: () => void): void {
    if (this.condition === 'awake') run();
    else this.waiting.push(run);
  }

  /** Runs nothing until it goes on. `asleep` is off the network as well. */
  stop(condition: 'held-up' | 'asleep'): void {
    if (this.condition === 'awake') this.since = this.network.now;
    this.condition = condition;
  }

  /**
   * Timers either count the time the machine stood still, and are late, or do not, and go on where they were.
   * What arrived in the meantime comes before them or after them.
   */
  goOn({ late, networkFirst }: { late: boolean; networkFirst: boolean }): void {
    const { network } = this;
    const gap = network.now - this.since;
    this.condition = 'awake';
    this.since = network.now;
    const arrived = () => { for (const run of this.waiting.splice(0)) network.after(0, () => this.deliver(run)); };
    if (networkFirst) arrived();
    for (const timer of [...this.timers].sort((a, b) => a.due - b.due)) {
      timer.task.cancelled = true;
      if (!late) timer.due += gap;
      timer.task = network.after(timer.due - network.now, () => this.fire(timer));
    }
    if (!networkFirst) arrived();
    network.changed();
  }
}

/** One direction of a connection: in order, and nothing is lost while it can still be sent again. */
class Pipe {
  private readonly queue: { data: Buffer | null }[] = [];
  private moving = false;

  constructor(private readonly network: VirtualNetwork, private readonly from: VirtualSocket, private readonly to: VirtualSocket) {}

  push(data: Buffer | null): void {
    this.queue.push({ data });
    this.pump();
  }

  /** The sender has forgotten the connection, so the other end only learns of it when it next sends something. */
  drop(): void {
    this.queue.length = 0;
    this.network.forget(this);
  }

  pump(): void {
    const from = this.from.machine;
    const to = this.to.machine;
    if (this.moving || this.queue.length === 0 || !this.network.reaches(from, to)) return;
    this.moving = true;
    this.network.after(this.network.latency(), () => {
      this.moving = false;
      if (this.network.reaches(from, to)) {
        const next = this.queue.shift();
        if (next) to.deliver(() => this.to.arrived(next.data));
        if (next?.data === null) this.network.forget(this);
      }
      this.pump();
    });
  }
}

/** What the session uses of a socket. */
export class VirtualSocket extends EventEmitter {
  pipe!: Pipe;
  destroyed = false;
  private flowing = false;
  private readonly early: (Buffer | null)[] = [];

  constructor(private readonly network: VirtualNetwork, readonly machine: VirtualMachine) {
    super();
  }

  get other(): VirtualSocket {
    return (this.pipe as unknown as { to: VirtualSocket }).to;
  }

  resume(): this {
    this.flowing = true;
    for (const data of this.early.splice(0)) this.arrived(data);
    return this;
  }

  arrived(data: Buffer | null): void {
    if (this.destroyed) return;
    if (!this.flowing) this.early.push(data);
    else if (data === null) this.destroy();
    else this.emit('data', data);
  }

  write(data: Buffer): boolean {
    if (this.destroyed) return true;
    const { other } = this;
    // The other machine answers that it does not know this connection.
    if (other.destroyed && other.wasForgotten) this.network.send(this.machine, other.machine, () => this.network.send(other.machine, this.machine, () => this.arrived(null)));
    else this.pipe.push(data);
    return true;
  }

  wasForgotten = false;

  end(): void {
    this.destroy();
  }

  destroy(): this {
    if (this.destroyed) return this;
    this.destroyed = true;
    if (!this.network.reaches(this.machine, this.other.machine) && this.network.random() < 0.5) {
      this.wasForgotten = true;
      this.pipe.drop();
    } else {
      this.pipe.push(null);
    }
    queueMicrotask(() => this.emit('close'));
    return this;
  }
}

function machineOf(identityId: string): VirtualMachine {
  return VirtualNetwork.current.machines.find((machine) => machine.server?.options.identity.id === identityId)!;
}

const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export class VirtualServer {
  readonly port: number;
  private readonly machine: VirtualMachine;
  isListening = false;

  constructor(readonly options: NodeServerOptions) {
    this.port = options.port;
    this.machine = VirtualNetwork.current.machines.find(({ address }) => address === options.bindAddress)!;
    this.machine.server = this;
  }

  async listen(): Promise<void> {
    this.isListening = true;
  }

  async close(): Promise<void> {
    this.isListening = false;
  }
}

export class VirtualClient {
  private closed = false;

  constructor(private readonly options: NodeClientOptions) {}

  close(): void {
    this.closed = true;
  }

  /** Rejects once the time to answer is over, on this machine's own clock. */
  private ask<T>({ address }: { address: string }, answer: (server: VirtualServer, from: VirtualMachine) => T): Promise<T> {
    if (this.closed) return Promise.reject(new Error('This machine has left the session.'));
    const from = machineOf(this.options.identity.id);
    const to = VirtualNetwork.current.machines.find((machine) => machine.address === address);
    return new Promise((resolve, reject) => {
      let open = true;
      const settle = (run: () => void) => {
        if (!open) return;
        open = false;
        from.clock.clearTimeout(timer);
        run();
      };
      const timer = from.clock.setTimeout(() => settle(() => reject(new Error('The other machine did not answer.'))), this.options.dialTimeoutMs);
      const isWanted = () => open;
      if (!to) return;
      VirtualNetwork.current.send(from, to, () => {
        let result: { value: T } | { error: unknown };
        try {
          if (!to.server?.isListening) throw new Error('Connection refused');
          result = { value: answer(to.server, from) };
        } catch (error) {
          result = { error };
        }
        VirtualNetwork.current.send(to, from, () => settle(() => {
          if ('error' in result) reject(result.error as Error);
          else resolve(result.value);
        }), isWanted);
      }, isWanted);
    });
  }

  async postForSigned(peer: { address: string }, _path: string, body: never): Promise<SignedText> {
    const offer = await this.ask(peer, (server, from) => server.options.joinCommit(body, from.address));
    return { body: JSON.stringify(offer), signature: '' };
  }

  async postSigned(peer: { address: string }, _path: string, label: string, value: object): Promise<void> {
    const body = JSON.stringify(value);
    const signed = { body, signature: sign(this.options.identity, label, this.options.sessionId, body) };
    await this.ask(peer, (server, from) => server.options.joinReveal(signed, from.address));
  }

  verifySigned(_publicKey: string, _label: string, signed: SignedText): unknown {
    return JSON.parse(signed.body);
  }

  async probe(peer: Peer, self: { hosting: boolean; port: number }): Promise<ProbeReply | null> {
    const { id, publicKey } = this.options.identity;
    return this.ask(peer, ({ options }, from) => (options.identity.id !== peer.id ? null : copyOf({
      nonce: '', ...options.probe({ id, known: options.rosterKey(id) === publicKey, fresh: true, hosting: self.hosting, address: from.address, port: self.port }),
    }))).catch(() => null);
  }

  /** Lost on a machine whose version does not know this. */
  async tellContinued(peer: Peer, self: { port: number }): Promise<void> {
    const { id } = this.options.identity;
    await this.ask(peer, ({ options }, from) => {
      if (options.identity.id === peer.id && from.server && !VirtualNetwork.current.olderVersion.has(options.identity.id)) options.continued({ id, address: from.address, port: self.port });
    }).catch(() => undefined);
  }

  async openChannel(peer: Peer): Promise<OpenedChannel> {
    const { id } = this.options.identity;
    let isWanted = true;
    const opened = this.ask(peer, ({ options }, from) => {
      const publicKey = options.identity.id === peer.id && options.isHosting() ? options.channelKey(id) : null;
      if (!publicKey) throw new Error('Forbidden');
      const [near, far] = VirtualNetwork.current.connect(from, machineOf(peer.id));
      const transcript = crypto.createHash('sha256').update(String(VirtualNetwork.current.random())).digest();
      const keys: ChannelKeys = { dialer: transcript, listener: transcript };
      const channel = { head: Buffer.alloc(0), keys, transcript };
      options.onChannel({ ...channel, socket: far as unknown as Duplex, memberId: id, publicKey, address: from.address });
      // A caller that has given up in the meantime closes the connection as soon as it can.
      VirtualNetwork.current.send(machineOf(peer.id), from, () => { if (!isWanted) near.destroy(); });
      return { ...channel, socket: near as unknown as Duplex };
    });
    try {
      return await opened;
    } catch (error) {
      isWanted = false;
      throw error;
    }
  }
}
