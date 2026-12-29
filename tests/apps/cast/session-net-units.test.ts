import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_OFF } from '@lumacast/protocol';
import { createSessionHandlers } from '../../../apps/cast/main/ipc/session';
import { NOTES, createDatagramDiscovery, decodeNote } from '../../../apps/cast/main/session/discovery';
import { RateLimiter, ReplayGuard } from '../../../apps/cast/main/session/guards';
import { createIdentity } from '../../../apps/cast/main/session/identity';
import {
  addMember, assignRole, createRoster, decideFailover, outranks, promoteMember, removeMember, updateMember,
} from '../../../apps/cast/main/session/roster';
import { LANE, SecureChannel, type Lane } from '../../../apps/cast/main/session/secure-channel';
import { createSessionService } from '../../../apps/cast/main/session/service';
import type { SessionRpcTarget } from '../../../apps/cast/main/session/service-contract';
import { SessionSettingsStore } from '../../../apps/cast/main/session/session-settings';
import {
  decodeHostControl, decodeMemberControl, readMessage, type ProbeReply, type WireMember, type WireRoster,
} from '../../../apps/cast/main/session/wire';
import { FakeProject, liveState } from './session-net-harness';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() }, app: { getPath: () => os.tmpdir() }, net: {}, protocol: {}, session: {} }));
afterEach(() => { vi.restoreAllMocks(); });

function person(name: string): Omit<WireMember, 'joinOrder'> {
  const { id, publicKey } = createIdentity();
  return { id, publicKey, name, canHost: true, online: true, addresses: ['127.0.0.1'], port: 1 };
}

function group(...names: string[]): { roster: WireRoster; ids: string[] } {
  const people = names.map(person);
  let roster = createRoster({ ...people[0]!, joinOrder: 0 });
  for (const entry of people.slice(1)) roster = addMember(roster, entry);
  return { roster, ids: people.map((entry) => entry.id) };
}

describe('the roster', () => {
  it('gives each role one owner, and returns it to the host when that member goes', () => {
    const { roster, ids: [host, b] } = group('host', 'b') as { roster: WireRoster; ids: [string, string] };
    const assigned = assignRole(assignRole(roster, 'show', b), 'stream', b);
    expect(assigned.owners).toEqual({ show: b, stream: b, automation: host });
    expect(assigned.revision).toBeGreaterThan(roster.revision);
    expect(removeMember(assigned, b).owners).toEqual({ show: host, stream: host, automation: host });
    expect(promoteMember(assigned, b, new Set()).owners).toEqual({ show: b, stream: b, automation: b });
  });

  it('makes room by dropping somebody who is gone, and never somebody online', () => {
    let { roster } = group('host');
    for (let index = 1; index < 32; index += 1) roster = addMember(roster, person(`m${index}`));
    expect(() => addMember(roster, person('late'))).toThrow('full');
    const gone = roster.members[5]!;
    const next = addMember(updateMember(roster, gone.id, { online: false }), person('late'));
    expect(next.members).toHaveLength(32);
    expect(next.members.some((member) => member.id === gone.id)).toBe(false);
  });
});

describe('choosing the next host', () => {
  const { roster, ids } = group('host', 'b', 'c', 'd');
  const [host, b, c, d] = ids as [string, string, string, string];
  const reply = (hostId: string | null, changes: Partial<ProbeReply> = {}): ProbeReply => ({
    nonce: 'n', known: true, hosting: false, hostId, connected: false, epoch: 1, online: 1, doubted: false, changedAt: 0, followers: [], ...changes,
  });
  const decide = (selfId: string, replies: [string, ProbeReply][], from = roster, searching: string[] = [], own = { stale: false, changedAt: 0 }) => (
    decideFailover({ selfId, roster: from, epoch: 1, ...own, replies: new Map(replies), searching: new Set(searching) })
  );
  const hosting = (changes: Partial<ProbeReply> = {}) => reply(null, { hosting: true, connected: true, epoch: 2, ...changes });

  it('takes the earliest member who can host and still answers', () => {
    expect(decide(b, [[c, reply(host)], [d, reply(host)]])).toEqual({ kind: 'promote' });
    expect(decide(c, [[b, reply(host)], [d, reply(host)]])).toEqual({ kind: 'wait' });
    expect(decide(c, [[d, reply(host)]])).toEqual({ kind: 'promote' });
    const cannot = updateMember(roster, b, { canHost: false });
    expect(decide(b, [[c, reply(host)]], cannot)).toEqual({ kind: 'wait' });
    expect(decide(c, [[b, reply(host)]], cannot)).toEqual({ kind: 'promote' });
  });

  it('waits while anybody still has the host, or nobody can be heard at all', () => {
    expect(decide(b, [[c, reply(host, { connected: true })], [d, reply(host)]])).toEqual({ kind: 'wait' });
    expect(decide(b, [])).toEqual({ kind: 'wait' });
    expect(decide(b, [], roster, [c])).toEqual({ kind: 'promote' });
    const pair = group('host', 'b');
    expect(decide(pair.ids[1]!, [], pair.roster)).toEqual({ kind: 'promote' });
  });

  it('follows a new host only when it is the one that should have taken over', () => {
    expect(decide(c, [[b, hosting()]])).toEqual({ kind: 'follow', hostId: b });
    expect(decide(d, [[c, hosting()]])).toEqual({ kind: 'follow', hostId: c });
    // B still answers and does not follow C, so C jumped the queue.
    expect(decide(d, [[c, hosting()], [b, reply(host)]])).toEqual({ kind: 'wait' });
    expect(decide(d, [[c, hosting()], [b, reply(c, { connected: true, epoch: 2 })]])).toEqual({ kind: 'follow', hostId: c });
    expect(decide(b, [[c, hosting()]])).toEqual({ kind: 'follow', hostId: c });
    expect(decide(c, [[b, hosting({ known: false })]])).toEqual({ kind: 'forgotten' });
  });

  it('goes back to a host that slept, unless somebody before this machine replaced it', () => {
    const slept = hosting({ epoch: 1, doubted: true });
    expect(decide(c, [[host, slept]])).toEqual({ kind: 'follow', hostId: host });
    expect(decide(c, [[host, slept], [b, hosting()]])).toEqual({ kind: 'follow', hostId: b });
    expect(decide(b, [[host, slept], [c, hosting()]])).toEqual({ kind: 'follow', hostId: host });
  });

  it('believes whoever ranks first after a sleep of its own', () => {
    const slept = { stale: true, changedAt: 5 };
    const doubted = hosting({ epoch: 1, doubted: true, changedAt: 5 });
    expect(decide(b, [[host, doubted], [c, hosting()]], roster, [], slept)).toEqual({ kind: 'follow', hostId: c });
    expect(decide(b, [[host, doubted], [c, hosting({ doubted: true, changedAt: 6 })]], roster, [], slept)).toEqual({ kind: 'follow', hostId: c });
    expect(decide(b, [[host, doubted], [c, hosting({ epoch: 1 })]], roster, [], slept)).toEqual({ kind: 'follow', hostId: host });
  });

  it('does not believe one machine after a sleep while somebody who stayed awake does not follow it', () => {
    const slept = { stale: true, changedAt: 5 };
    const claim = hosting({ epoch: 9, changedAt: 9 });
    const follow = { kind: 'follow', hostId: c };
    expect(decide(b, [[c, claim], [d, reply(host)]], roster, [], slept)).toEqual({ kind: 'wait' });
    expect(decide(b, [[c, claim]], roster, [], slept)).toEqual(follow);
    expect(decide(b, [[c, claim], [d, reply(host, { doubted: true })]], roster, [], slept)).toEqual(follow);
    expect(decide(b, [[c, claim], [d, reply(c, { connected: true })]], roster, [], slept)).toEqual(follow);
    expect(decide(b, [[c, { ...claim, online: 2 }], [d, reply(host)]], roster, [], slept)).toEqual(follow);
  });

  it('leaves it to a machine that stayed awake, or else to the newest copy', () => {
    const slept = (changedAt: number) => ({ stale: true, changedAt });
    const older = hosting({ epoch: 1, doubted: true, changedAt: 4 });
    expect(decide(b, [[c, reply(host)]], roster, [], slept(0))).toEqual({ kind: 'wait' });
    expect(decide(c, [[b, reply(host, { doubted: true })]])).toEqual({ kind: 'promote' });
    expect(decide(b, [[c, reply(host, { doubted: true, changedAt: 5 })]], roster, [], slept(4))).toEqual({ kind: 'wait' });
    expect(decide(c, [[b, reply(host, { doubted: true, changedAt: 4 })]], roster, [], slept(5))).toEqual({ kind: 'promote' });
    // The host is back, but without a change that this machine has.
    expect(decide(b, [[host, older], [c, reply(host)]], roster, [], { stale: false, changedAt: 5 })).toEqual({ kind: 'promote' });
    expect(decide(b, [[host, { ...older, online: 2 }], [c, reply(host)]], roster, [], { stale: false, changedAt: 5 })).toEqual({ kind: 'follow', hostId: host });
  });

  it('puts any number of hosts in one order', () => {
    const ranks = [1, 2, 3].flatMap((online) => [1, 2].flatMap((epoch) => [true, false].flatMap((doubted) => [4, 5].map((changedAt) => (
      { id: `${changedAt}${epoch}${online}${doubted}`, online, epoch, doubted, changedAt }
    )))));
    const [first, second] = [{ id: 'z', online: 2, epoch: 2, doubted: false, changedAt: 1 }, { id: 'a', online: 2, epoch: 1, doubted: false, changedAt: 1 }];
    expect(outranks({ ...first, online: 1, doubted: true }, { ...second, online: 1 })).toBe(false);
    expect(outranks({ ...first, online: 2, doubted: true }, { ...second, online: 1 })).toBe(true);
    expect(outranks({ ...first, online: 2 }, { ...second, online: 3, doubted: true, changedAt: 9 })).toBe(true);
    expect(outranks({ ...first, doubted: true }, { ...second, doubted: true, changedAt: 2 })).toBe(false);
    expect(outranks({ ...first, doubted: true }, { ...second, doubted: true })).toBe(true);
    expect(outranks({ ...first, online: 3 }, second)).toBe(true);
    expect(outranks(first, second)).toBe(false);
    expect(outranks({ ...first, epoch: 1 }, second)).toBe(false);
    const sorted = [...ranks].sort((x, y) => (outranks(x, y) ? -1 : 1));
    for (const [index, better] of sorted.entries()) {
      for (const worse of sorted.slice(index + 1)) expect([outranks(better, worse), outranks(worse, better)]).toEqual([true, false]);
    }
  });
});

it('refuses messages unless every part of them is understood', () => {
  const read = (message: unknown) => readMessage(decodeHostControl, Buffer.from(JSON.stringify(message)));
  const { roster, ids } = group('host', 'b');
  expect(read({ t: 'roster', roster })).toEqual({ t: 'roster', roster });
  const swapped = { ...roster, members: roster.members.map((member) => ({ ...member, publicKey: createIdentity().publicKey })) };
  for (const bad of [
    swapped, { ...roster, hostId: 'nobody' }, { ...roster, members: [...roster.members, roster.members[0]] },
    { ...roster, members: Array(40).fill(roster.members[0]) },
  ]) expect(() => read({ t: 'roster', roster: bad })).toThrow();
  expect(() => read({ t: 'moved', hostId: ids[1], address: 'example.com', port: 1 })).toThrow();
  for (const message of [null, [], 'x', { t: 'constructor' }, { t: 'end', extra: 1 }, { t: 'live', state: {} }]) expect(() => read(message)).toThrow();
  const nested = (depth: number) => Buffer.from(`{"t":"stream","id":"x","command":${'['.repeat(depth)}${']'.repeat(depth)}}`);
  expect(() => readMessage(decodeMemberControl, nested(2))).not.toThrow();
  expect(() => readMessage(decodeMemberControl, nested(100))).toThrow();
});

describe('the encrypted channel', () => {
  /** Two connected sockets whose bytes can be changed on the way. */
  function wire(alter: (chunk: Buffer, index: number) => Buffer[] = (chunk) => [chunk]) {
    let index = 0;
    const ends: Duplex[] = [];
    const make = (other: () => Duplex, change: typeof alter) => new Duplex({
      read() { /* pushed by the other end */ },
      write(chunk: Buffer, _encoding, done) {
        setImmediate(() => {
          for (const part of change(chunk, index++)) if (!other().destroyed) other().push(part);
          done();
        });
      },
    });
    ends.push(make(() => ends[1]!, alter), make(() => ends[0]!, (chunk) => [chunk]));
    const [there, back] = [crypto.randomBytes(32), crypto.randomBytes(32)];
    const received: { lane: Lane; bytes: Buffer }[] = [];
    const base = { limits: { 0: 1_000, 1: 10_000_000, 2: 1_000 }, maxQueuedBytes: 50_000_000, onActivity: () => undefined, onClose: () => undefined };
    const sender = new SecureChannel({ ...base, socket: ends[0]!, sendKey: there, receiveKey: back, onMessage: () => undefined });
    const receiver = new SecureChannel({
      ...base, socket: ends[1]!, sendKey: back, receiveKey: there, onMessage: (lane, bytes) => { received.push({ lane, bytes }); },
    });
    return { sender, receiver, received, ends };
  }

  it('lets urgent messages pass a large one, and keeps only the newest picture', async () => {
    const { sender, received } = wire();
    const large = crypto.randomBytes(2_000_000);
    sender.send(LANE.project, large);
    for (const picture of ['one', 'two', 'three']) sender.send(LANE.frame, picture, 'program');
    sender.send(LANE.control, 'beat');
    await vi.waitFor(() => expect(received.map(({ lane }) => lane)).toContain(LANE.project));
    await vi.waitFor(() => expect(received.map(({ lane }) => lane)).toContain(LANE.frame));
    expect(received).toHaveLength(3);
    expect(received[0]).toEqual({ lane: LANE.control, bytes: Buffer.from('beat') });
    expect(received.find(({ lane }) => lane === LANE.project)!.bytes.equals(large)).toBe(true);
    expect(String(received.find(({ lane }) => lane === LANE.frame)!.bytes)).toBe('three');
  });

  it.each([
    ['changed', (chunk: Buffer, index: number) => { if (index === 0) chunk[10]! ^= 1; return [chunk]; }],
    ['repeated', (chunk: Buffer) => [chunk, chunk]],
    ['dropped', (chunk: Buffer, index: number) => (index === 0 ? [] : [chunk])],
  ])('closes when data is %s', async (_what, alter) => {
    const { sender, receiver, received } = wire(alter);
    sender.send(LANE.control, 'a');
    await new Promise((resolve) => setTimeout(resolve, 20));
    sender.send(LANE.control, 'b');
    await vi.waitFor(() => expect(receiver.isClosed).toBe(true));
    expect(received.length).toBeLessThan(2);
  });

  it('closes on a message above its limit', async () => {
    const { sender, receiver, received } = wire();
    sender.send(LANE.control, 'x'.repeat(1_001));
    await vi.waitFor(() => expect(receiver.isClosed).toBe(true));
    expect(received).toEqual([]);
  });

  it('closes on an empty part of a message, which no limit would ever stop', async () => {
    const { sender, receiver, received, ends } = wire();
    sender.send(LANE.control, '');
    await vi.waitFor(() => expect(received).toHaveLength(1));
    const { seal } = sender as unknown as { seal(lane: Lane, final: boolean, fragment: Buffer): Buffer };
    ends[0]!.write(seal.call(sender, LANE.control, false, Buffer.alloc(0)));
    await vi.waitFor(() => expect(receiver.isClosed).toBe(true));
    expect(received).toHaveLength(1);
  });

  it('gives up on a machine that never reads its answers, sooner before it is let in', () => {
    const stuck = new Duplex({ read() { /* nothing arrives */ }, write() { /* never done */ }, highWaterMark: 1 });
    const channel = new SecureChannel({
      socket: stuck, sendKey: crypto.randomBytes(32), receiveKey: crypto.randomBytes(32), limits: { 0: 1, 1: 0, 2: 0 },
      maxQueuedBytes: 100, onMessage: () => undefined, onActivity: () => undefined, onClose: () => undefined,
    });
    channel.send(LANE.control, 'x'.repeat(50));
    channel.send(LANE.control, 'x'.repeat(90));
    expect(channel.isClosed).toBe(false);
    channel.setLimits({ 0: 1, 1: 0, 2: 0 }, 200);
    channel.send(LANE.control, 'x'.repeat(90));
    expect(channel.isClosed).toBe(false);
    channel.send(LANE.control, 'x'.repeat(90));
    expect(channel.isClosed).toBe(true);
  });
});

it('limits requests per sender and in total, and forgets with time', () => {
  const limiter = new RateLimiter(1_000, 2, 3);
  expect(['a', 'a', 'a', 'b', 'c'].map((key) => limiter.take(key, 0))).toEqual([true, true, false, true, false]);
  expect(limiter.take('a', 1_000)).toBe(true);
});

it('accepts a signed request once, within its window, and refuses more than it can remember', () => {
  const guard = new ReplayGuard(1_000, 2);
  expect(guard.accept('a', '1', 5_000, 5_000)).toBe(true);
  expect(guard.accept('a', '1', 5_000, 5_500)).toBe(false);
  expect(guard.accept('a', '2', 5_000, 6_001)).toBe(false);
  expect(guard.accept('a', '3', Number.NaN, 5_000)).toBe(false);
  expect(guard.accept('b', '1', 5_000, 5_000)).toBe(true);
  expect(guard.accept('b', '2', 5_000, 5_000)).toBe(false);
  expect(guard.accept('b', '2', 9_000, 9_000)).toBe(true);
});

it('remembers the operator and that sessions have been used, and survives a damaged file', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-settings-'));
  try {
    const store = new SessionSettingsStore(directory);
    expect(store.hasBeenUsed()).toBe(false);
    store.markUsed();
    store.setName('Ana');
    const { id } = store.person();
    const again = new SessionSettingsStore(directory);
    expect(again.hasBeenUsed()).toBe(true);
    expect(again.name).toBe('Ana');
    expect(again.person().id).toBe(id);
    fs.writeFileSync(path.join(directory, 'session-settings.json'), '{');
    const damaged = new SessionSettingsStore(directory);
    expect(damaged.hasBeenUsed()).toBe(false);
    expect(damaged.person().id).not.toBe(id);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

it('goes by the machine’s name until the operator gives one, and says nothing before sessions are used', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-account-'));
  vi.spyOn(os, 'hostname').mockReturnValue('booth-mac.local');
  const sent: Uint8Array[] = [];
  const service = createSessionService({
    userDataPath: directory, project: new FakeProject(directory), onEvent: () => undefined, isBroadcasting: () => false,
    discovery: { listen: () => undefined, send: (data) => { sent.push(data); }, close: () => undefined },
  });
  try {
    expect(sent).toEqual([]);
    const account = service.discover();
    expect(account).toEqual({ name: 'booth-mac', id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{4} [0-9A-HJKMNP-TV-Z]{4}$/) });
    expect(decodeNote(NOTES.presence, sent[0]!)).toMatchObject({ name: 'booth-mac', sessionId: null });

    service.setName({ name: ' Mia ' });
    expect(service.discover()).toEqual({ ...account, name: 'Mia' });
    expect(decodeNote(NOTES.presence, sent.at(-1)!)).toMatchObject({ name: 'Mia' });
    // One kind of note is never read as another.
    expect(decodeNote(NOTES.beacon, sent[0]!)).toBeNull();
  } finally {
    await service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

it('announces over real datagrams to several listeners on one machine', async () => {
  // Only the loopback interface, so nothing leaves this machine.
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '127.0.0.1/8' }],
  });
  const port = 40_000 + crypto.randomInt(9_000);
  const transports = [createDatagramDiscovery(port), createDatagramDiscovery(port), createDatagramDiscovery(port)] as const;
  const heard: string[][] = [[], []];
  try {
    transports[0].listen((data, address) => heard[0]!.push(`${address} ${Buffer.from(data).toString()}`));
    transports[1].listen((data, address) => heard[1]!.push(`${address} ${Buffer.from(data).toString()}`));
    await vi.waitFor(() => {
      transports[2].send(Buffer.from('hello'));
      expect(heard.every((messages) => messages.includes('127.0.0.1 hello'))).toBe(true);
    }, { timeout: 3_000, interval: 50 });
  } finally {
    for (const transport of transports) transport.close();
  }
});

it('goes on trying to listen after the socket has failed, and says so once', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '127.0.0.1/8' }],
  });
  const squatter = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => squatter.bind(0, resolve));
  const { port } = squatter.address();
  const [listener, sender] = [createDatagramDiscovery(port, 20), createDatagramDiscovery(port, 20)];
  const heard: string[] = [];
  try {
    listener.listen((data) => heard.push(Buffer.from(data).toString()));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(warn).toHaveBeenCalledTimes(1);
    await new Promise<void>((resolve) => squatter.close(() => resolve()));
    await vi.waitFor(() => {
      sender.send(Buffer.from('hello'));
      expect(heard).toContain('hello');
    }, { timeout: 3_000, interval: 50 });
  } finally {
    listener.close();
    sender.close();
  }
});

describe('the session operations', () => {
  const event = {} as never;

  it('say so when there is no session service', () => {
    const handlers = createSessionHandlers(null);
    expect(handlers.sessionGetState(event)).toEqual(SESSION_OFF);
    expect(() => handlers.sessionStart(event, { name: 'a' })).toThrow('Sessions are not available.');
  });

  it('pass on only decoded input', () => {
    const calls: [string, unknown[]][] = [];
    const target = new Proxy({}, {
      get: (_target, name: string) => (...args: unknown[]) => { calls.push([name, args]); },
    }) as SessionRpcTarget;
    const handlers = createSessionHandlers(target);
    void handlers.sessionStart(event, { name: 'Sunday' });
    void handlers.sessionPublishLive(event, liveState());
    void handlers.sessionPublishStream(event, null);
    void handlers.sessionSendStream(event, { type: 'saveReplay' });
    void handlers.sessionWatchStream(event, true);
    void handlers.sessionGetState(event);
    const good = [
      ['start', [{ name: 'Sunday' }]], ['publishLive', [liveState()]], ['publishStream', [null]],
      ['sendStream', [{ type: 'saveReplay' }]], ['watchStream', [true]], ['replay', []], ['getState', []],
    ];
    expect(calls).toEqual(good);
    const bad = 'nonsense' as never;
    for (const run of [
      () => handlers.sessionSetName(event, bad), () => handlers.sessionInvite(event, bad), () => handlers.sessionCancelInvite(event, bad),
      () => handlers.sessionDeclineInvite(event, bad),
      () => handlers.sessionStart(event, bad), () => handlers.sessionJoin(event, bad), () => handlers.sessionAnswerJoin(event, bad),
      () => handlers.sessionAssignRole(event, bad), () => handlers.sessionRequestRole(event, bad), () => handlers.sessionAnswerRole(event, bad),
      () => handlers.sessionSendLive(event, bad), () => handlers.sessionSendStream(event, bad), () => handlers.sessionPerformed(event, bad),
      () => handlers.sessionPublishLive(event, bad), () => handlers.sessionPublishStream(event, bad),
      () => handlers.sessionPublishStreamFrame(event, bad), () => handlers.sessionWatchStream(event, bad),
    ]) expect(run).toThrow();
    expect(calls).toHaveLength(good.length);
  });
});
