import http from 'node:http';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_PROTOCOL_VERSION } from '@lumacast/protocol';
import { NOTES, decodeBeaconDatagram, decodeNote, encodeBeacon } from '../../../apps/cast/main/session/discovery';
import {
  createIdentity, joinCode, joinCommitment, personProofParts, randomToken, sign, signAllegiance, type SessionIdentity,
} from '../../../apps/cast/main/session/identity';
import { HOST_LIMITS, Link } from '../../../apps/cast/main/session/link';
import { NodeClient, type Peer } from '../../../apps/cast/main/session/node-client';
import { mediaRequestParts, NodeServer } from '../../../apps/cast/main/session/node-server';
import { LANE } from '../../../apps/cast/main/session/secure-channel';
import {
  decodeHostControl, decodeJoinOffer, readMessage, type HostControl, type ProbeReply, type WireRoster,
} from '../../../apps/cast/main/session/wire';
import { SleepyNetwork, TestNetwork, askToJoin, follows, host, isHosting, join, onlineNames, pause, until, type TestNode } from './session-net-harness';

vi.setConfig({ testTimeout: 15_000 });
let network: TestNetwork;
let ana: TestNode;
let ben: TestNode;
const cleanups: (() => void | Promise<void>)[] = [];
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  network = new TestNetwork();
  [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
  await host(ana);
  await join(ben, ana, ['show']);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await network.close();
  vi.restoreAllMocks();
});

const hostKey = (): string => network.beacons.filter(({ from }) => from === ana).map(({ data }) => decodeBeaconDatagram(data)).find((beacon) => beacon !== null)!.hostKey;
const hostPeer = (): Peer => ({ id: ana.id, publicKey: hostKey(), address: '127.0.0.1', port: ana.port });

function clientFor(identity: SessionIdentity): NodeClient {
  const client = new NodeClient({ identity, sessionId: ana.active.sessionId, dialTimeoutMs: 500, connect: undefined });
  cleanups.push(() => client.close());
  return client;
}

async function dial(identity: SessionIdentity) {
  const opened = await clientFor(identity).openChannel(hostPeer());
  const received: HostControl[] = [];
  const link = new Link({ ...opened, side: 'dialer', limits: HOST_LIMITS }, () => Date.now(), {
    message: (lane, bytes) => { if (lane === LANE.control) received.push(readMessage(decodeHostControl, bytes)); },
    closed: () => undefined,
  });
  link.control({ t: 'auth', signature: sign(identity, 'channel-dialer', opened.transcript), port: 1, held: null });
  link.channel.start(opened.head);
  cleanups.push(() => link.channel.destroy());
  return { link, received };
}

/** Who is asking, signed as the host expects it. */
function proofFor(joinerKey: string, requestId: string, person = createIdentity()) {
  const request = { sessionId: ana.active.sessionId, hostKey: hostKey(), requestId, joinerKey };
  return { personKey: person.publicKey, personProof: sign(person, 'person', ...personProofParts(request)) };
}

/** Somebody the operator let in, whose machine then does whatever it likes. */
async function insider() {
  const name = 'Mal';
  const identity = createIdentity();
  const client = clientFor(identity);
  const nonce = randomToken();
  const signed = await client.postForSigned(hostPeer(), '/session/join', {
    version: SESSION_PROTOCOL_VERSION, sessionId: ana.active.sessionId, hostId: ana.id, name, port: 1, commitment: joinCommitment(identity.publicKey, nonce, name, 1),
  });
  const offer = client.verifySigned(hostKey(), 'join-offer', signed, decodeJoinOffer);
  await client.postSigned(hostPeer(), '/session/reveal', 'join-reveal', {
    requestId: offer.requestId, publicKey: identity.publicKey, nonce, ...proofFor(identity.publicKey, offer.requestId),
  });
  const { link, received } = await dial(identity);
  const beat = setInterval(() => link.control({ t: 'ping', at: Date.now() }), 40);
  cleanups.push(() => clearInterval(beat));
  const request = await until('the host is asked', () => ana.active.joinRequests.find((entry) => entry.name === name));
  await ana.service.answerJoin({ requestId: request.id, accept: true, roles: [] });
  const admitted = await until('Mal is in', () => received.find((message) => message.t === 'admitted'));
  link.control({ t: 'ready' });
  return { identity, link, received, roster: (admitted as { roster: WireRoster }).roster };
}

function send(options: http.RequestOptions, body?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: ana.port, agent: false, ...options }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += String(chunk); });
      response.on('end', () => resolve({ status: response.statusCode!, text }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

function mediaHeaders(
  identity: SessionIdentity, from: string, fileName: string,
  changes: { method?: string; to?: string; time?: number; range?: string; length?: string } = {},
) {
  const time = String(changes.time ?? Date.now());
  const nonce = randomToken();
  const parts = mediaRequestParts({
    sessionId: ana.active.sessionId, to: changes.to ?? ana.id, from, method: changes.method ?? 'GET', path: `/media/${fileName}`,
    range: changes.range ?? '', length: changes.length ?? '', time, nonce,
  });
  return { 'x-lumacast-member': from, 'x-lumacast-time': time, 'x-lumacast-nonce': nonce, 'x-lumacast-signature': sign(identity, 'media', ...parts) };
}

describe('a member pretending to be another', () => {
  it('cannot open the other member’s connection or disturb it', async () => {
    const mal = await insider();
    const benKey = mal.roster.members.find((member) => member.id === ben.id)!.publicKey;
    const { link, received } = await dial({ ...mal.identity, id: ben.id, publicKey: benKey });
    await until('it is thrown out', () => link.channel.isClosed);
    expect(received).toEqual([]);
    expect(ana.active.roster.members.find((member) => member.id === ben.id)!.online).toBe(true);
    expect(follows(ben, ana)).toBe(true);
  });

  it('cannot use the other member’s role or act as the host', async () => {
    const mal = await insider();
    const cat = await join(await network.node('Cat'), ana);
    cat.service.requestRole({ role: 'show' });
    await until('Ana is asked', () => ana.active.roleRequests.length === 1);
    mal.link.control({ t: 'live', id: 'x', intent: { type: 'layer.clearAll' } });
    const answer = await until('Mal is answered', () => mal.received.find((message) => message.t === 'performResult'));
    expect(answer).toEqual({ t: 'performResult', id: 'x', result: { ok: false, reason: 'Ben controls Show' } });
    expect(ana.active.roster.owners.show).toBe(ben.id);
    expect(ana.payloads('perform')).toEqual([]);

    const { id } = mal.identity;
    mal.link.control({ t: 'roster', roster: { ...mal.roster, owners: { show: id, stream: id, automation: id } } });
    await until('Mal is thrown out', () => mal.link.channel.isClosed);
    expect(ana.active.roster.owners.show).toBe(ben.id);
    expect(follows(ben, ana) && follows(cat, ana)).toBe(true);
  });

  it('cannot sign media requests as the other member', async () => {
    const mal = await insider();
    const file = ana.project.addFile(Buffer.from('hello'));
    expect((await send({ path: `/media/${file}`, headers: mediaHeaders(mal.identity, ben.id, file) })).status).toBe(403);
    expect(await send({ path: `/media/${file}`, headers: mediaHeaders(mal.identity, mal.identity.id, file) })).toEqual({ status: 200, text: 'hello' });
  });
});

describe('a member that claims to host', () => {
  /** Mal, let in and gone again, answers every question about who hosts with `claim`, and has beacons point the host, and the `others`, to it. */
  async function pretender(claim: (mal: SessionIdentity) => Partial<ProbeReply>, others: TestNode[] = [], isAnswering = false) {
    const { identity, link, roster } = await insider();
    link.channel.destroy();
    await until('Mal is offline', () => ana.active.roster.members.some((member) => member.id === identity.id && !member.online));
    const { sessionId } = ana.active;
    const seen = { questions: 0, channels: 0 };
    const server = new NodeServer({
      identity, sessionId, bindAddress: '127.0.0.1', port: 0, maxUploadBytes: 1, retryMs: 1_000, now: () => Date.now(), sessionNow: () => Date.now(),
      rosterKey: () => null, channelKey: (id) => roster.members.find((member) => member.id === id)?.publicKey ?? null, isHosting: () => true,
      joinCommit: () => ({}), joinReveal: () => undefined, continued: () => undefined, onChannel: (channel) => {
        seen.channels += 1;
        if (!isAnswering) return;
        // Keeps the connection alive, and never lets anybody in.
        const answering = new Link({ ...channel, side: 'listener', limits: HOST_LIMITS }, () => Date.now(), { message: () => undefined, closed: () => undefined });
        answering.channel.start(channel.head);
        const pongs = setInterval(() => { if (!answering.channel.isClosed) answering.control({ t: 'pong', at: Date.now(), now: Date.now() }); }, 40);
        cleanups.push(() => { clearInterval(pongs); answering.channel.destroy(); });
      },
      probe: () => {
        seen.questions += 1;
        return { known: true, hosting: true, hostId: identity.id, connected: true, epoch: 2, online: 999, doubted: false, changedAt: Number.MAX_SAFE_INTEGER, followers: [], ...claim(identity) };
      },
      libraryFile: async () => null, receiveMedia: async () => undefined,
    });
    await server.listen();
    cleanups.push(() => server.close());
    network.outsiders.add(server.port);
    const beacon = encodeBeacon({
      version: SESSION_PROTOCOL_VERSION, sessionId, epoch: 2, name: 'x', hostName: 'x', hostKey: identity.publicKey, memberCount: 9, port: server.port, ended: false,
    }, identity);
    const timer = setInterval(() => { for (const node of [ana, ...others]) network.inject(node, beacon); }, 40);
    cleanups.push(() => clearInterval(timer));
    return seen;
  }

  const identityOf = (node: TestNode): SessionIdentity => (
    (node.service as unknown as { session: { node: { identity: SessionIdentity } } }).session.node.identity
  );

  it.each<[string, (mal: SessionIdentity) => Partial<ProbeReply>]>([
    ['many members and no proof', () => ({})],
    ['a doubt of its own', () => ({ doubted: true })],
    ['many takeovers', () => ({ epoch: 30 })],
    ['the first epoch', () => ({ epoch: 1 })],
    ['an epoch before the first', () => ({ epoch: 0 })],
    ['followers whose signatures it made up', (mal) => ({
      followers: [ben.id, 'nobody'].map((id) => ({ id, ...signAllegiance(mal, ana.active.sessionId, mal.id, 2, Date.now() + 1_000) })),
    })],
    // As if Mal had really hosted Ben once.
    ['what a member signed before it went back to this host', (mal) => ({
      followers: [{ id: ben.id, ...signAllegiance(identityOf(ben), ana.active.sessionId, mal.id, 2, 1_000) }],
    })],
  ])('is not believed: %s', async (_what, claim) => {
    const seen = await pretender(claim);
    await until('Mal is asked several times', () => seen.questions > 3);
    // Both the machine that runs this and Ben may have been held up meanwhile.
    await until('Ben follows Ana', () => follows(ben, ana));
    expect(ana.payloads('state').every((state) => state.phase !== 'active' || state.roster.hostId === ana.id)).toBe(true);
    expect(seen.channels).toBe(0);
  });

  it.each([1, 2])('gets nothing from the first host while that is all alone either (epoch %i)', async (epoch) => {
    await ben.service.leave();
    const seen = await pretender(() => ({ epoch }));
    await until('Mal is asked several times', () => seen.questions > 3);
    expect(isHosting(ana)).toBe(true);
  });

  it('cannot push the epoch out of reach', async () => {
    const cat = await join(await network.node('Cat'), ana);
    const seen = await pretender(() => ({ epoch: Number.MAX_SAFE_INTEGER }));
    await until('Mal is asked several times', () => seen.questions > 3);
    network.split([ana], [ben, cat]);
    await until('one of the others hosts', () => (isHosting(ben) && follows(cat, ben)) || (isHosting(cat) && follows(ben, cat)));
    const [next, other] = isHosting(ben) ? [ben, cat] : [cat, ben];
    network.heal();
    await until('Ana follows', () => follows(ana, next) && onlineNames(other).length === 3);
    network.kill(next);
    await until('Ana hosts again', () => isHosting(ana) && follows(other, ana));
    expect(ana.active.epoch).toBeLessThan(100);
  });

  it('cannot leave a project behind that nobody can change', async () => {
    const { node } = (ana.service as unknown as { session: { node: { changedAt: number } } }).session;
    node.changedAt = Number.MAX_SAFE_INTEGER;
    ana.project.add('a', 'A');
    ana.project.add('b', 'B');
    await until('Ben has both', () => ben.project.names().includes('A') && ben.project.names().includes('B'));
  });

  it('does not get the show from a host that was held up before the members it expects had come back', async () => {
    const cat = await join(await network.node('Cat'), ana);
    let claims = false;
    const seen = await pretender(() => ({ epoch: 9, hosting: claims }));
    network.split([ana], [ben, cat]);
    await until('one of the others hosts', () => (isHosting(ben) && follows(cat, ben)) || (isHosting(cat) && follows(ben, cat)));
    const [next, other] = isHosting(ben) ? [ben, cat] : [cat, ben];
    network.heal();
    await until('Ana follows', () => follows(ana, next) && onlineNames(other).length === 3);
    network.kill(next);
    const role = () => (ana.service as unknown as { session: { role: { kind: string } } }).session.role.kind;
    await until('Ana takes over', () => role() === 'host');
    network.split([ana], [other]);
    claims = true;
    network.holdUp(150);
    const before = seen.questions;
    await until('Mal is asked', () => seen.questions > before + 2);
    expect(role()).toBe('host');
  });

  it.each([
    { epoch: 2, doubted: false }, { epoch: 30, doubted: false }, { epoch: 2, doubted: true },
  ])('does not get the show from a host that wakes while another member can still be asked: %j', async (claim) => {
    const sleepy = new SleepyNetwork();
    await network.close();
    network = sleepy;
    [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    const seen = await pretender(() => claim);
    sleepy.sleep(ben);
    sleepy.sleep(ana);
    await pause(700);
    const before = seen.questions;
    sleepy.wake(ana);
    await until('Mal is asked', () => seen.questions > before + 1);
    expect(isHosting(ana)).toBe(true);
    sleepy.wake(ben);
    await until('Ben is back', () => follows(ben, ana));
    expect(isHosting(ana)).toBe(true);
    expect(seen.channels).toBe(0);
  });

  it.each([true, false])('does not get a member that wakes while another is awake (the host is there: %s)', async (isHostThere) => {
    const sleepy = new SleepyNetwork();
    await network.close();
    network = sleepy;
    [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    const cat = await network.node('Cat');
    await host(ana);
    await join(ben, ana);
    await join(cat, ana);
    const seen = await pretender(() => ({ epoch: 9 }), [ben]);
    sleepy.sleep(ben);
    if (!isHostThere) sleepy.sleep(ana);
    await pause(700);
    sleepy.wake(ben);
    await until('Ben is back', () => (isHostThere ? follows(ben, ana) : (isHosting(ben) && follows(cat, ben)) || (isHosting(cat) && follows(ben, cat))), 25_000);
    expect(seen.questions).toBeGreaterThan(0);
    expect(seen.channels).toBe(0);
  }, 30_000);

  it.each([false, true])('is passed over by the operators who choose to, whatever it claims later (it answers: %s)', async (isAnswering) => {
    const sleepy = new SleepyNetwork();
    await network.close();
    network = sleepy;
    [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    const cat = await network.node('Cat');
    await host(ana);
    await join(ben, ana);
    await join(cat, ana);
    let epoch = 9;
    const seen = await pretender(() => ({ epoch }), [ben, cat], isAnswering);
    for (const node of [ana, ben, cat]) sleepy.sleep(node);
    await pause(700);
    sleepy.wake(ben);
    sleepy.wake(cat);
    const asked = (node: TestNode) => node.active.keptOutBy?.memberId;
    await until('both are asked', () => asked(ben) && asked(ben) === asked(cat));
    expect([ben, cat].some(isHosting)).toBe(false);
    const memberId = asked(ben)!;
    ben.service.continueWithout({ memberId });
    cat.service.continueWithout({ memberId });
    const isSettled = () => (isHosting(ben) && follows(cat, ben)) || (isHosting(cat) && follows(ben, cat));
    await until('one of them hosts', isSettled);
    epoch = 40;
    const { channels } = seen;
    await pause(1_500);
    expect(isSettled()).toBe(true);
    expect(seen.channels).toBe(channels);
  });

  it('cannot talk a host out of hosting by saying that it went on without it', async () => {
    const mal = await insider();
    const tell = (identity: SessionIdentity, body: object = {}) => {
      const text = JSON.stringify({ sessionId: ana.active.sessionId, from: identity.id, to: ana.id, nonce: randomToken(), sentAt: Date.now(), port: 1, ...body });
      return send({ path: '/session/continued', method: 'POST' }, JSON.stringify({ body: text, signature: sign(identity, 'continued', ana.active.sessionId, text) }));
    };
    const stranger = createIdentity();
    expect((await tell(stranger)).status).toBe(403);
    expect((await tell(stranger, { from: mal.identity.id })).status).toBe(403);
    expect((await tell(mal.identity, { to: ben.id })).status).toBe(404);
    expect((await tell(mal.identity)).status).toBe(204);
    // Not even once nobody follows it any more: it started the session.
    network.kill(ben);
    await until('Ana is alone', () => !onlineNames(ana).includes('Ben'));
    expect((await tell(mal.identity)).status).toBe(204);
    await pause(500);
    expect(isHosting(ana)).toBe(true);
  });
});

describe('strangers', () => {
  it('get nothing but the chance to ask', async () => {
    const stranger = createIdentity();
    await expect(clientFor(stranger).openChannel(hostPeer())).rejects.toThrow('Forbidden');
    const file = ana.project.addFile(Buffer.from('hello'));
    expect((await send({ path: `/media/${file}`, headers: mediaHeaders(stranger, stranger.id, file) })).status).toBe(403);
    expect((await send({ path: `/media/${file}` })).status).toBe(403);
    expect(await clientFor(stranger).probe(hostPeer(), { hosting: true, port: 1, sentAt: Date.now() })).toMatchObject({ known: false });
    expect((await send({ path: '/' })).status).toBe(404);
    expect((await send({ path: '/session/join', method: 'POST', headers: { origin: 'http://evil.test' } }, '{}')).status).toBe(403);
    expect((await send({ path: '/session/join', method: 'POST' }, 'x'.repeat(20_000))).status).toBe(413);
    expect((await send({ path: '/session/join', method: 'POST' }, '{')).status).toBe(400);
  });

  it('cannot flood the host with requests', async () => {
    const statuses: number[] = [];
    for (let index = 0; index < 12; index += 1) {
      statuses.push((await send({ path: '/session/join', method: 'POST' }, JSON.stringify({
        version: SESSION_PROTOCOL_VERSION, sessionId: ana.active.sessionId, hostId: ana.id, name: `n${index}`, port: 1, commitment: 'c',
      }))).status);
    }
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(6);
    // Nobody who has not proved a key reaches the operator.
    expect(ana.active.joinRequests).toEqual([]);
  });

  it('cannot hold connections open under the name of the host, or take every place under another', async () => {
    const stranger = createIdentity();
    await expect(clientFor({ ...stranger, id: ana.id }).openChannel(hostPeer())).rejects.toThrow('Forbidden');
    // A member's id gets past the first question. Only the first message has to prove it.
    let refused = 0;
    let settled = 0;
    const startedAt = Date.now();
    await Promise.all(Array.from({ length: 12 }, async () => {
      const { socket } = await clientFor({ ...stranger, id: ben.id }).openChannel(hostPeer());
      cleanups.push(() => { socket.destroy(); });
      // The ones let in are closed as well, but only once their time to prove it is up.
      await Promise.race([new Promise<void>((resolve) => { socket.once('close', () => { refused += 1; resolve(); }).resume(); }), pause(60)]);
      settled += 1;
    }));
    expect([settled, refused], `after ${Date.now() - startedAt} ms`).toEqual([12, 4]);
    expect(follows(ben, ana)).toBe(true);
  });

  it('cannot keep a refused connection open by never closing its side', async () => {
    const socket = net.connect({ port: ana.port, host: '127.0.0.1', allowHalfOpen: true });
    cleanups.push(() => { socket.destroy(); });
    let answer = '';
    socket.on('data', (data: Buffer) => { answer += data.toString(); });
    socket.write('GET /nowhere HTTP/1.1\r\nhost: a\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n');
    await vi.waitFor(() => expect(answer).toMatch(/^HTTP\/1\.1 4\d\d /));
    const { session } = ana.service as unknown as { session: { node: { server: { sockets: Map<net.Socket, string> } } } };
    await vi.waitFor(() => expect([...session.node.server.sockets.keys()].some((held) => held.remotePort === socket.localPort)).toBe(false));
  });

  it('cannot change the key behind the code after seeing the host’s half', async () => {
    const [first, second] = [createIdentity(), createIdentity()];
    const nonce = randomToken();
    const client = clientFor(second);
    const signed = await client.postForSigned(hostPeer(), '/session/join', {
      version: SESSION_PROTOCOL_VERSION, sessionId: ana.active.sessionId, hostId: ana.id, name: 'Mal', port: 1, commitment: joinCommitment(first.publicKey, nonce, 'Mal', 1),
    });
    const { requestId } = client.verifySigned(hostKey(), 'join-offer', signed, decodeJoinOffer);
    const reveal = { requestId, publicKey: second.publicKey, nonce, ...proofFor(second.publicKey, requestId) };
    await expect(client.postSigned(hostPeer(), '/session/reveal', 'join-reveal', reveal)).rejects.toThrow('Forbidden');
    await expect(client.openChannel(hostPeer())).rejects.toThrow('Forbidden');
    expect(ana.active.joinRequests).toEqual([]);
  });

  it('cannot take the place of somebody who was invited', async () => {
    const guest = await network.node('Guest');
    guest.service.discover();
    const person = await until('Ana sees Guest', () => ana.active.people.find((entry) => entry.name === 'Guest'));
    ana.service.invite({ personIds: [person.id], roles: ['show'] });
    const personKey = await until('the key is on the network', () => network.beacons
      .map(({ data }) => decodeNote(NOTES.presence, data)).find((note) => note?.name === 'Guest')?.personKey);

    const mal = createIdentity();
    const ask = async (proof: (requestId: string) => object) => {
      const nonce = randomToken();
      const client = clientFor(mal);
      const signed = await client.postForSigned(hostPeer(), '/session/join', {
        version: SESSION_PROTOCOL_VERSION, sessionId: ana.active.sessionId, hostId: ana.id, name: 'Guest', port: 1,
        commitment: joinCommitment(mal.publicKey, nonce, 'Guest', 1),
      });
      const { requestId } = client.verifySigned(hostKey(), 'join-offer', signed, decodeJoinOffer);
      await client.postSigned(hostPeer(), '/session/reveal', 'join-reveal', { requestId, publicKey: mal.publicKey, nonce, ...proof(requestId) });
    };
    await expect(ask((requestId) => ({ ...proofFor(mal.publicKey, requestId), personKey }))).rejects.toThrow('Forbidden');
    // Under a key of their own they are only somebody else with the same name.
    await ask((requestId) => proofFor(mal.publicKey, requestId));
    await dial(mal);
    await until('Ana is asked', () => ana.active.joinRequests.some((entry) => entry.name === 'Guest'));
    expect(ana.active.invitations).toHaveLength(1);
    expect(ana.active.roster.members.map((member) => member.name)).not.toContain('Guest');
  });

  it('standing between two machines produce different codes on them', () => {
    const [realHost, joiner, middle] = [createIdentity(), createIdentity(), createIdentity()];
    const nonces = { hostNonce: randomToken(), joinerNonce: randomToken() };
    const onHost = joinCode({ sessionId: 's', hostKey: realHost.publicKey, joinerKey: middle.publicKey, ...nonces });
    const onJoiner = joinCode({ sessionId: 's', hostKey: middle.publicKey, joinerKey: joiner.publicKey, ...nonces });
    expect(onHost).toMatch(/^\d{6}$/);
    expect(onHost).not.toBe(onJoiner);
  });

  it('answering in place of the host are noticed', async () => {
    const real = createIdentity();
    const server = new NodeServer({
      identity: { ...createIdentity(), id: ana.id }, sessionId: ana.active.sessionId, bindAddress: '127.0.0.1', port: 0, maxUploadBytes: 1, retryMs: 1_000,
      now: () => Date.now(), sessionNow: () => Date.now(),
      rosterKey: () => real.publicKey, channelKey: () => real.publicKey, isHosting: () => true, joinCommit: () => ({}), joinReveal: () => undefined,
      probe: ({ known }) => ({ known, hosting: true, hostId: ana.id, connected: true, epoch: 9, online: 9, doubted: false, changedAt: 0, followers: [] }),
      continued: () => undefined, onChannel: () => undefined, libraryFile: async () => null, receiveMedia: async () => undefined,
    });
    await server.listen();
    cleanups.push(() => server.close());
    const peer = { ...hostPeer(), port: server.port };
    await expect(clientFor(real).openChannel(peer)).rejects.toThrow('Another machine answered in place of the host.');
    expect(await clientFor(real).probe(peer, { hosting: false, port: 1, sentAt: Date.now() })).toBeNull();
  });
});

describe('media requests', () => {
  it('work once, for one file, range, machine and moment', async () => {
    const { identity } = await insider();
    const file = ana.project.addFile(Buffer.from('hello world'));
    const other = ana.project.addFile(Buffer.from('other'));
    const signed = (changes = {}) => mediaHeaders(identity, identity.id, file, changes);
    const headers = { ...signed({ range: 'bytes=0-4' }), range: 'bytes=0-4' };
    expect(await send({ path: `/media/${file}`, headers })).toEqual({ status: 206, text: 'hello' });
    expect((await send({ path: `/media/${file}`, headers })).status).toBe(403);

    expect((await send({ path: `/media/${file}`, headers: { ...signed(), range: 'bytes=0-4' } })).status).toBe(403);
    expect((await send({ path: `/media/${other}`, headers: signed() })).status).toBe(403);
    expect((await send({ path: `/media/${file}`, method: 'HEAD', headers: signed() })).status).toBe(403);
    expect((await send({ path: `/media/${file}`, headers: signed({ to: ben.id }) })).status).toBe(403);
    for (const time of [Date.now() - 120_000, Date.now() + 120_000]) {
      expect((await send({ path: `/media/${file}`, headers: signed({ time }) })).status).toBe(403);
    }
    expect((await send({ path: '/media/../session-settings.json', headers: signed() })).status).toBe(404);
  });

  it('refuse an upload without a size, and one larger than allowed before reading it', async () => {
    const { identity } = await insider();
    const file = `${'a'.repeat(64)}.bin`;
    const unsized = { ...mediaHeaders(identity, identity.id, file, { method: 'PUT' }), 'transfer-encoding': 'chunked' };
    expect((await send({ path: `/media/${file}`, method: 'PUT', headers: unsized }, 'x')).status).toBe(411);
    const length = String(20 * 1024 ** 3);
    const headers = { ...mediaHeaders(identity, identity.id, file, { method: 'PUT', length }), 'content-length': length };
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: ana.port, path: `/media/${file}`, method: 'PUT', headers, agent: false }, (response) => {
        resolve(response.statusCode!);
        request.destroy();
      });
      request.on('error', reject);
      request.flushHeaders();
    });
    expect(status).toBe(413);
  });
});

describe('beacons', () => {
  it('never move a session, whatever they claim', async () => {
    const mal = await insider();
    const claim = (identity: SessionIdentity) => encodeBeacon({
      version: SESSION_PROTOCOL_VERSION, sessionId: ana.active.sessionId, epoch: 99, name: 'Sunday', hostName: 'Ana', hostKey: identity.publicKey, memberCount: 30, port: 1, ended: false,
    }, identity);
    for (const node of [ana, ben]) {
      for (const identity of [createIdentity(), mal.identity]) network.inject(node, claim(identity), '10.0.0.9');
      const forged = Buffer.from(claim(mal.identity));
      forged[forged.length - 20]! ^= 1;
      network.inject(node, forged);
      network.inject(node, Buffer.alloc(5_000, 1));
    }
    await pause(200);
    expect(isHosting(ana) && follows(ben, ana)).toBe(true);
    expect(ana.active.epoch).toBe(1);
  });

  it('are remembered only for members, however many keys sign one', async () => {
    const mal = await insider();
    const claim = (identity: SessionIdentity) => encodeBeacon({
      version: SESSION_PROTOCOL_VERSION, sessionId: ana.active.sessionId, epoch: 1, name: 'Sunday', hostName: 'Ana', hostKey: identity.publicKey, memberCount: 2, port: 1, ended: false,
    }, identity);
    for (let index = 0; index < 20; index += 1) network.inject(ben, claim(createIdentity()), `10.0.0.${index}`);
    network.inject(ben, claim(mal.identity), '10.0.0.99');
    const { session } = ben.service as unknown as { session: { node: { rumours: Map<string, unknown> } } };
    expect([...session.node.rumours.keys()].filter((id) => id !== ana.id)).toEqual([mal.identity.id]);
  });

  it('must be signed by the key they name, and a replayed one does no harm', async () => {
    const cat = await network.node('Cat');
    const genuine = network.beacons.find(({ from, data }) => from === ana && decodeBeaconDatagram(data))!.data;
    const mal = createIdentity();
    const body = decodeBeaconDatagram(genuine)!;
    expect(body).toMatchObject({ name: 'Sunday', hostName: 'Ana' });
    expect(decodeBeaconDatagram(encodeBeacon(body, mal))).toBeNull();
    expect(decodeBeaconDatagram(encodeBeacon({ ...body, hostKey: mal.publicKey }, mal))).not.toBeNull();
    // The session id names a folder.
    expect(decodeBeaconDatagram(encodeBeacon({ ...body, hostKey: mal.publicKey, sessionId: '../../outside-the-folder' }, mal))).toBeNull();

    cat.service.discover();
    network.inject(cat, genuine, '127.0.0.2');
    expect((await askToJoin(cat, ana)).code).toMatch(/^\d{6}$/);
  });
});

it('ends only the connection on which something was damaged', async () => {
  const mal = await insider();
  const { options } = mal.link.channel as unknown as { options: { socket: net.Socket } };
  options.socket.write(Buffer.from([0, 0, 0, 20, ...Array<number>(20).fill(7)]));
  await until('Mal is cut off', () => mal.link.channel.isClosed);
  await until('the roster says so', () => ana.active.roster.members.some((member) => member.name === 'Mal' && !member.online));
  expect(follows(ben, ana)).toBe(true);
});
