import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_PROTOCOL_VERSION, sessionMemberNames, sessionRoleOwnerName, type SessionActionResult, type SessionLiveIntent } from '@lumacast/protocol';
import type { RemoteStudioState } from '@lumacast/stream-model';
import { decodeBeaconDatagram, encodeBeacon } from '../../../apps/cast/main/session/discovery';
import { createIdentity } from '../../../apps/cast/main/session/identity';
import {
  SleepyNetwork, TestNetwork, askToJoin, follows, host, isHosting, join, liveState, onlineNames, pause, row, sha, until, type TestNode,
} from './session-net-harness';

vi.setConfig({ testTimeout: 15_000 });
let network: TestNetwork;
beforeEach(() => {
  network = new TestNetwork();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await network.close();
  vi.restoreAllMocks();
});

const TAKE: SessionLiveIntent = {
  type: 'slide.take', itemRef: { type: 'presentation', id: 'p1' }, slideId: 's1', playlistEntryId: null, kind: 'take',
};

const STUDIO: RemoteStudioState = {
  revision: 7, studioMode: true, previewSceneId: 'a', programSceneId: 'b', scenes: [{ id: 'a', name: 'A', sources: [] }], canTransition: true,
  transition: { type: 'Fade', color: '#000000', durationMs: 300, active: false, types: ['Fade'] }, mixer: [], channels: [],
};

/** The host's renderer, answering everything it is asked to do. */
function answerPerforms(node: TestNode, result: SessionActionResult = { ok: true }): void {
  let answered = 0;
  const timer = setInterval(() => {
    const requests = node.payloads('perform');
    for (; answered < requests.length; answered += 1) node.service.performed({ requestId: requests[answered]!.requestId, result });
  }, 2);
  timer.unref();
}

async function trio(roles: { ben?: ('show' | 'stream' | 'automation')[] } = {}): Promise<[TestNode, TestNode, TestNode]> {
  const [ana, ben, cat] = [await network.node('Ana'), await network.node('Ben'), await network.node('Cat')];
  await host(ana);
  await join(ben, ana, roles.ben ?? []);
  await join(cat, ana);
  await until('everybody is known', () => [ana, ben, cat].every((node) => onlineNames(node).length === 3));
  return [ana, ben, cat];
}

describe('joining a session', () => {
  it('keeps the host and joiner reachable when their preferred port is taken', async () => {
    const other = await host(await network.node('Other'));
    const ana = await host(await network.node('Ana', { port: other.port }));
    const ben = await join(await network.node('Ben', { port: other.port }), ana);
    await until('both members can host', () => ben.active.roster.members.every((member) => member.canHost));
    expect(new Set([other.port, ana.port, ben.port]).size).toBe(3);
    expect(follows(ben, ana)).toBe(true);
  });

  it('shows the same code on both screens, copies the project and grants the chosen roles', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    ana.project.library = { ...ana.project.library, playlists: [row('a', 'Songs')] };
    await host(ana);
    const { requestId, code } = await askToJoin(ben, ana);
    expect(code).toMatch(/^\d{6}$/);
    expect(ana.active.joinRequests).toEqual([{ id: requestId, name: 'Ben', code }]);
    expect(ben.state).toMatchObject({ phase: 'joining', stage: 'waiting', code });
    expect(ben.project.copy).toBeNull();

    await ana.service.answerJoin({ requestId, accept: true, roles: ['show'] });
    await until('Ben owns Show', () => ben.state.phase === 'active' && ben.active.roster.owners.show === ben.id);
    expect(ben.project.names()).toEqual(['Songs']);
    expect(ana.active.roster).toEqual(ben.active.roster);
    expect(ana.active.roster.owners).toEqual({ show: ben.id, stream: ana.id, automation: ana.id });
    expect(ana.active.joinRequests).toEqual([]);
    await until('Ben can be reached', () => ben.active.roster.members.every((member) => member.canHost));

    const order = ben.events.map((entry) => entry.event);
    const active = ben.events.findIndex((entry) => entry.event === 'state' && entry.payload.phase === 'active');
    expect(order.indexOf('project')).toBeLessThan(active);
    expect(ana.payloads('project')[0]).toMatchObject({ kind: 'reset', epoch: 1 });
  });

  it('can be declined, and leaves nothing behind', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    const { requestId } = await askToJoin(ben, ana);
    await ana.service.answerJoin({ requestId, accept: false, roles: [] });
    await until('Ben is told', () => ben.state.phase === 'off');
    expect(ben.state).toMatchObject({ lastEnd: { reason: 'declined' } });
    expect(ben.project.mode).toBe('library');
    expect(ana.active.roster.members).toHaveLength(1);
  });

  it('can be cancelled while waiting', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await askToJoin(ben, ana);
    await ben.service.leave();
    expect(ben.state).toMatchObject({ phase: 'off', lastEnd: { reason: 'left' } });
    await until('the request is gone', () => ana.active.joinRequests.length === 0);
  });

  it('is refused while this machine is streaming or recording', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben', { broadcasting: () => true })];
    await host(ana);
    await expect(askToJoin(ben, ana)).rejects.toThrow('Stop streaming and recording');
    expect(ben.state.phase).toBe('off');
    expect(ana.active.joinRequests).toEqual([]);
  });

  it('measures how far the host’s clock is from its own, and still gets media', async () => {
    const [ana, ben] = [await network.node('Ana', { clockOffsetMs: 3_600_000 }), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    await until('the clocks are compared', () => Math.abs(ben.active.clockOffsetMs - 3_600_000) < 50);
    expect(ana.active.clockOffsetMs).toBe(0);
    const file = ana.project.addFile(Buffer.from('hello'));
    expect(await (await ben.service.fetchMedia(file, { method: 'GET', range: null }))!.text()).toBe('hello');
  });

  it('lists a session of another version, and does not join it', async () => {
    const ben = await network.node('Ben');
    ben.service.discover();
    const identity = createIdentity();
    network.inject(ben, encodeBeacon({
      version: SESSION_PROTOCOL_VERSION + 1, sessionId: 'a-later-session-1', epoch: 1, name: 'Later', hostName: 'Zoe', hostKey: identity.publicKey, memberCount: 1, port: 1, ended: false,
    }, identity));
    const { state } = ben;
    expect(state).toMatchObject({ phase: 'off', listings: [{ name: 'Later', compatible: false }] });
    const listingId = state.phase === 'off' ? state.listings[0]!.id : '';
    await expect(ben.service.join({ listingId })).rejects.toThrow('different version');
  });

  it('gives up on a host that disappears before letting anyone in', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await askToJoin(ben, ana);
    network.kill(ana);
    await until('Ben is told', () => ben.state.phase === 'off');
    expect(ben.state).toMatchObject({ lastEnd: { reason: 'failed', message: 'The host is no longer there.' } });
  });

  it('moves a large project while heartbeats keep both sides connected', async () => {
    // The app's own limit. Both machines share this process, so the test's shorter one also trips on its own work.
    const timing = { lostMs: 4_000 };
    const [ana, ben] = [await network.node('Ana', { timing }), await network.node('Ben', { timing })];
    ana.project.ballast = Array.from({ length: 30_000 }, (_, index) => row(`e${index}`, 'x'.repeat(1_000)));
    await host(ana);
    const { requestId } = await askToJoin(ben, ana);
    await ana.service.answerJoin({ requestId, accept: true, roles: [] });
    await until('Ben is copying', () => ben.payloads('state').some((state) => state.phase === 'joining' && state.stage === 'copying'));
    ana.project.add('late', 'Added while copying');
    await until('Ben has it all', () => ben.state.phase === 'active' && ben.project.names().includes('Added while copying'), 15_000);
    expect(ben.project.copy!.playlistEntries).toHaveLength(30_000);
    expect(ben.payloads('state').some((state) => state.phase === 'active' && state.connection !== 'connected')).toBe(false);
    expect(ana.payloads('state').some((state) => state.phase === 'active' && state.roster.members.some((member) => !member.online))).toBe(false);
  }, 20_000);
});

describe('roles and live actions', () => {
  it('runs an action only for the owner of its role, whatever the sender claims', async () => {
    const [ana, ben, cat] = await trio({ ben: ['show'] });
    answerPerforms(ana);
    expect(await ben.service.sendLive(TAKE)).toEqual({ ok: true });
    expect(ana.payloads('perform')).toEqual([{
      requestId: expect.any(String), receivedAtMs: expect.any(Number), memberId: ben.id, kind: 'live', intent: TAKE,
    }]);
    expect(await cat.service.sendLive(TAKE)).toEqual({ ok: false, reason: 'Ben controls Show' });
    expect(await ana.service.sendLive(TAKE)).toEqual({ ok: false, reason: 'Ben controls Show' });
    expect(await ben.service.sendLive({ type: 'cue.run', cueId: 'c' })).toEqual({ ok: false, reason: 'Ana controls Automation' });
    expect(await ben.service.sendStream({ type: 'saveReplay' })).toEqual({ ok: false, reason: 'Ana controls Stream' });
    expect(ana.payloads('perform')).toHaveLength(1);
    expect(Math.abs(Date.now() - ana.payloads('perform')[0]!.receivedAtMs)).toBeLessThan(5_000);
  });

  it('tells operators who share a name apart when it refuses', async () => {
    const [ana, ben, other] = [await network.node('Ana'), await network.node('Ben'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    await join(other, ana, ['show']);
    expect(await ana.service.sendLive(TAKE)).toEqual({ ok: false, reason: `${sessionRoleOwnerName(ana.active.roster, 'show')} controls Show` });
    expect(sessionRoleOwnerName(ana.active.roster, 'show')).not.toBe('Ben');
    network.kill(other);
    await until('the second Ben is gone', () => ana.active.roster.members.some((member) => member.id === ana.active.roster.owners.show && !member.online));
    const { show } = ana.active.roster.owners;
    expect(() => ana.service.assignRole({ role: 'stream', memberId: show })).toThrow(`${sessionMemberNames(ana.active.roster).get(show)} is not connected.`);
  });

  it('answers for a renderer that never does', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana, ['show']);
    expect(await ben.service.sendLive(TAKE)).toEqual({ ok: false, reason: 'The host did not answer.' });
  });

  it('hands a role over when the host accepts, whoever has it, and leaves it when the host declines', async () => {
    const [ana, ben, cat] = await trio({ ben: ['show'] });
    cat.service.requestRole({ role: 'show' });
    const [request] = await until('Ana is asked', () => ana.active.roleRequests.length === 1 && ana.active.roleRequests);
    await until('Cat waits', () => cat.active.roleRequests.length === 1);
    expect(ben.active.roleRequests).toEqual([]);
    expect(() => ben.service.answerRole({ requestId: request!.id, accept: true })).toThrow('Only the host');

    ana.service.answerRole({ requestId: request!.id, accept: false });
    await until('Cat is told', () => cat.active.roleRequests.length === 0);
    expect(cat.active.roster.owners.show).toBe(ben.id);

    cat.service.requestRole({ role: 'show' });
    const [again] = await until('Ana is asked again', () => ana.active.roleRequests.length === 1 && ana.active.roleRequests);
    ana.service.answerRole({ requestId: again!.id, accept: true });
    await until('Cat owns Show everywhere', () => [ana, ben, cat].every((node) => node.active.roster.owners.show === cat.id));

    ana.service.assignRole({ role: 'show', memberId: ana.id });
    await until('Ana took it back', () => [ana, ben, cat].every((node) => node.active.roster.owners.show === ana.id));
    expect(() => ben.service.assignRole({ role: 'show', memberId: ben.id })).toThrow('Only the host');
  });

  it('gives the roles of somebody who leaves back to the host', async () => {
    const [ana, ben] = await trio({ ben: ['show', 'stream'] });
    expect(ana.project.guard).toMatchObject({ selfOwnsShow: false });
    await ben.service.leave();
    await until('Ben is gone', () => ana.active.roster.members.length === 2);
    expect(ana.active.roster.owners).toEqual({ show: ana.id, stream: ana.id, automation: ana.id });
    expect(ana.project.guard).toMatchObject({ selfOwnsShow: true });
    expect(ben.state).toMatchObject({ phase: 'off', lastEnd: { reason: 'left' }, keptCopy: null });
  });

  it('sends live state to everyone, and pictures only to those watching', async () => {
    const [ana, ben, cat] = await trio();
    ana.service.publishLive(liveState(3));
    await until('it arrives', () => [ben, cat].every((node) => node.payloads('live').at(-1)?.contentSeq === 3));
    expect(ana.payloads('live')).toEqual([]);

    const frame = { view: 'preview' as const, data: Uint8Array.from([1, 2, 3]) };
    ana.service.publishStreamFrame(frame);
    ben.service.watchStream(true);
    await until('the host knows', () => ana.payloads('streamWatched').at(-1) === true);
    ana.service.publishStreamFrame(frame);
    await until('Ben sees it', () => ben.payloads('streamFrame').length === 1);
    expect(ben.payloads('streamFrame')).toEqual([frame]);
    expect(cat.payloads('streamFrame')).toEqual([]);
    ben.service.watchStream(false);
    await until('nobody watches', () => ana.payloads('streamWatched').at(-1) === false);
  });
});

describe('a window that reloads during a session', () => {
  it('gets the host’s Stream state again when it opens Stream', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    ana.service.publishStream(STUDIO);
    await until('it arrives', () => ben.payloads('stream').at(-1) !== null);
    ben.events.length = 0;
    ben.service.watchStream(true);
    expect(ben.payloads('stream')).toEqual([STUDIO]);
    ben.service.watchStream(false);
    expect(ben.payloads('stream')).toHaveLength(1);
  });

  it('hears again whether anybody watches this host’s Stream', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    ben.service.watchStream(true);
    await until('the host knows', () => ana.payloads('streamWatched').at(-1) === true);
    ana.events.length = 0;
    ana.service.replay();
    expect(ana.events).toEqual([{ event: 'streamWatched', payload: true }]);
  });

  it('gets the live state again on a client and on the host, and never an action twice', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana, ['show']);
    ana.service.publishLive(liveState(0));
    await until('it arrives', () => ben.payloads('live').length === 1);
    ben.service.replay();
    expect(ben.payloads('live')).toEqual([liveState(0), liveState(0)]);

    const lost = ben.service.sendLive(TAKE);
    await until('the host is asked', () => ana.payloads('perform').length === 1);
    ana.events.length = 0;
    ana.service.replay();
    // The show comes first, for a window that has just started and knows nothing.
    expect(ana.events).toEqual([{ event: 'live', payload: liveState(0) }, { event: 'streamWatched', payload: false }]);
    expect(await lost).toEqual({ ok: false, reason: 'The host did not answer.' });
    expect(ana.payloads('perform')).toEqual([]);
  });

  it('publishes live state that waits for everything committed before the reload', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    ana.project.add('a', 'One');
    ana.project.add('b', 'Two');
    ana.service.publishLive(liveState(0));
    await until('it arrives', () => ben.payloads('live').at(-1)?.contentSeq === 2);
  });

  it('is sent nothing when there is no session', async () => {
    const ana = await network.node('Ana');
    ana.events.length = 0;
    ana.service.replay();
    ana.service.watchStream(true);
    expect(ana.events).toEqual([]);
  });
});

describe('project changes', () => {
  it('writes on the host and settles once the change has been applied here', async () => {
    const [ana, ben, cat] = await trio();
    const result = await ben.service.write('add', ['b', 'From Ben', undefined]);
    expect(result).toEqual({ seq: 1, result: { id: 'b' } });
    expect(ben.project.position.seq).toBe(1);
    expect(ben.payloads('project').at(-1)).toMatchObject({ kind: 'patch', seq: 1, patch: { version: 1 } });
    expect(ana.project.peers).toEqual([{ memberId: ben.id, ownsShow: false }]);
    await expect(ben.service.write('restoreFromSnapshot', [])).rejects.toThrow('A peer may not do that.');
    expect(await ben.service.write('read', [1])).toEqual({ seq: null, result: [1] });
    await expect(ana.service.write('add', ['x', 'x'])).rejects.toThrow();

    await Promise.all(Array.from({ length: 60 }, (_, index) => (
      index % 3 === 0 ? Promise.resolve(ana.project.add(`r${index}`, `row ${index}`))
        : (index % 3 === 1 ? ben : cat).service.write('add', [`r${index}`, `row ${index}`])
    )));
    await until('all are level', () => [ben, cat].every((node) => node.project.position.seq === ana.project.position.seq));
    expect(ben.project.copy!.playlists).toEqual(ana.project.library.playlists);
    expect(cat.project.copy!.playlists).toEqual(ana.project.library.playlists);
    const seqs = cat.payloads('project').map((change) => change.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('copies the whole project again after a gap', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    ben.project.dropNextApply = true;
    const written = ben.service.write('add', ['a', 'One']);
    await expect(written).resolves.toMatchObject({ seq: 1 });
    expect(ben.project.names()).toEqual(['One']);
    expect(ben.payloads('project').at(-1)).toMatchObject({ kind: 'reset', seq: 1 });
  });

  it('comes back after a broken connection without copying an unchanged project again', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana, ['show']);
    const copies = ana.project.snapshots;
    network.split([ana], [ben]);
    network.heal();
    await until('Ben is back', () => ben.payloads('state').some((state) => state.phase === 'active' && state.connection === 'reconnecting')
      && follows(ben, ana));
    expect(ana.project.snapshots).toBe(copies);
    expect(isHosting(ana)).toBe(true);
    expect(ben.active.roster.owners.show).toBe(ben.id);

    network.split([ana], [ben]);
    ana.project.add('n', 'While away');
    network.heal();
    await until('Ben catches up', () => follows(ben, ana) && ben.project.names().includes('While away'));
  });
});

describe('media', () => {
  it('uploads, verifies, serves ranges and mirrors files', async () => {
    const [ana, ben, cat] = await trio();
    const content = crypto.randomBytes(300_000);
    const name = ben.project.addFile(content);
    await ben.service.uploadMedia(name, path.join(ben.project.mediaDirectory, name));
    expect(sha(fs.readFileSync((await ana.project.libraryFile(name))!))).toBe(name.slice(0, 64));

    const part = await cat.service.fetchMedia(name, { method: 'GET', range: 'bytes=100-199' });
    expect(part!.status).toBe(206);
    expect(part!.headers.get('content-range')).toBe('bytes 100-199/300000');
    expect(Buffer.from(await part!.arrayBuffer()).equals(content.subarray(100, 200))).toBe(true);
    expect((await cat.service.fetchMedia(name, { method: 'GET', range: 'bytes=900000-' }))!.status).toBe(416);
    expect((await cat.service.fetchMedia(name, { method: 'HEAD', range: null }))!.headers.get('content-length')).toBe('300000');
    expect(await cat.service.fetchMedia(`${'0'.repeat(64)}.bin`, { method: 'GET', range: null })).toBeNull();
    expect(await cat.service.fetchMedia('../secret', { method: 'GET', range: null })).toBeNull();

    cat.project.missing = [name];
    ana.project.add('m', 'Uses the file');
    await until('Cat has the file', () => fs.existsSync(path.join(cat.project.mediaDirectory, name)) && cat.active.pendingMedia === 0);
  });

  it('refuses an upload that is too large or does not match its name', async () => {
    const ana = await network.node('Ana', { maxUploadBytes: 1_000 });
    const ben = await network.node('Ben');
    await host(ana);
    await join(ben, ana);
    const large = ben.project.addFile(crypto.randomBytes(200_000));
    await expect(ben.service.uploadMedia(large, path.join(ben.project.mediaDirectory, large))).rejects.toThrow('too large');
    const wrong = `${'a'.repeat(64)}.bin`;
    const file = path.join(ben.project.mediaDirectory, wrong);
    fs.writeFileSync(file, 'not that');
    await expect(ben.service.uploadMedia(wrong, file)).rejects.toThrow('did not arrive intact');
    expect(fs.readdirSync(ana.project.mediaDirectory)).toEqual([]);
    expect(follows(ben, ana)).toBe(true);
  });
});

describe('losing the host', () => {
  it('passes the show to the next in line and rejects a write in flight', async () => {
    const [ana, ben, cat] = await trio({ ben: ['stream'] });
    ana.project.add('a', 'Before');
    ana.service.publishLive(liveState(1));
    await until('all are level', () => [ben, cat].every((node) => node.project.position.seq === 1 && node.payloads('live').length > 0));
    let release: () => void = () => undefined;
    ana.project.holdWrites = new Promise((resolve) => { release = resolve; });
    const inFlight = cat.service.write('add', ['c', 'Lost']);
    const outcome = expect(inFlight).rejects.toThrow('The host was lost before this change was saved.');
    await pause(30);
    network.kill(ana);
    await outcome;
    release();
    await until('Ben hosts and Cat follows', () => isHosting(ben) && follows(cat, ben));

    expect(ben.active.epoch).toBe(2);
    expect(ben.active.roster.owners).toEqual({ show: ben.id, stream: ben.id, automation: ben.id });
    expect(ben.project.mode).toBe('hosting');
    expect(cat.project.names()).toEqual(['Before']);
    expect(cat.payloads('project').at(-1)).toMatchObject({ kind: 'reset', epoch: 2 });
    expect(cat.payloads('live').at(-1)).toEqual(liveState(1));
    await cat.service.write('add', ['d', 'After']);
    expect(ben.project.names()).toEqual(['Before', 'After']);

    await ben.service.leave();
    await until('Cat is told', () => cat.state.phase === 'off');
    expect(cat.state).toMatchObject({ lastEnd: { reason: 'ended-by-host' }, keptCopy: null });
    expect(ben.state).toMatchObject({ phase: 'off', keptCopy: { name: 'Session copy' } });
    expect(await ben.service.saveCopy()).toBe(true);
    expect(ben.state).toMatchObject({ keptCopy: null });
  });

  it('notices a host that goes silent without closing the connection', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    ben.events.length = 0;
    network.freeze(ben, ana);
    // From the history: over loopback the new connection can be there before anybody looks.
    await until('Ben notices', () => ben.payloads('state').some((state) => state.phase === 'active' && state.connection === 'reconnecting'));
    await until('Ben reconnects instead of taking over', () => follows(ben, ana));
    expect(isHosting(ana)).toBe(true);
  });

  it.each(['leaves', 'quits'])('keeps the copy of a member that %s while taking over', async (how) => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    let release: () => void = () => undefined;
    ben.project.holdPromotion = new Promise((resolve) => { release = resolve; });
    network.kill(ana);
    await until('Ben is taking over', () => ben.active.connection === 'taking-over');
    const gone = how === 'leaves' ? ben.service.leave() : ben.service.dispose();
    release();
    await gone;
    await pause(100);
    expect(ben.state.phase).toBe('off');
    expect(ben.project).toMatchObject({ mode: 'library', kept: [{ name: 'Session copy' }] });
  });

  it('never fails over after a clean end', async () => {
    const [ana, ben, cat] = await trio();
    await ana.service.leave();
    await until('both are told', () => ben.state.phase === 'off' && cat.state.phase === 'off');
    await pause(300);
    expect([ben, cat].map((node) => node.state.phase)).toEqual(['off', 'off']);
    expect(ben.project.kept).toEqual([]);
  });

  it('treats quitting as the host like losing it', async () => {
    const [ana, ben, cat] = await trio();
    await ana.service.dispose();
    await until('Ben hosts and Cat follows', () => isHosting(ben) && follows(cat, ben));
  });

  it('waits when only this machine is cut off, and stays with the host the others still have', async () => {
    const [ana, ben, cat] = await trio();
    network.split([ben], [ana, cat]);
    await until('Ben notices', () => ben.active.connection === 'reconnecting');
    await pause(500);
    expect(ben.active.connection).toBe('reconnecting');
    expect(isHosting(ben)).toBe(false);
    expect(follows(cat, ana)).toBe(true);
    network.heal();
    await until('Ben is back', () => follows(ben, ana));
    expect(ana.active.epoch).toBe(1);

    // Ben loses the host but still reaches Cat, who has it.
    network.split([ben], [ana]);
    await until('Ben notices again', () => ben.active.connection === 'reconnecting');
    await pause(400);
    expect(isHosting(ben)).toBe(false);
  });

  it('keeps the copy of a member that leaves while cut off', async () => {
    const [ana, ben] = await trio();
    network.kill(ben);
    await until('Ben notices', () => ben.active.connection === 'reconnecting');
    await ben.service.leave();
    expect(ben.state).toMatchObject({ phase: 'off', lastEnd: { reason: 'left' }, keptCopy: { name: 'Session copy' } });
    expect(isHosting(ana)).toBe(true);
  });

  it('passes over a next in line that died with the host', async () => {
    const nodes = [await network.node('Ana'), await network.node('Ben'), await network.node('Cat'), await network.node('Dan')];
    const [ana, ben, cat, dan] = nodes as [TestNode, TestNode, TestNode, TestNode];
    await host(ana);
    for (const node of [ben, cat, dan]) await join(node, ana);
    await until('everybody is known', () => nodes.every((node) => onlineNames(node).length === 4));
    network.split([ana, ben], [cat, dan]);
    network.split([ana], [ben]);
    await until('Cat hosts and Dan follows', () => isHosting(cat) && follows(dan, cat));
    // Ben returns to find it settled, although Ben was next in line.
    network.heal();
    network.kill(ana);
    await until('Ben follows Cat', () => follows(ben, cat));
  });

  it('never promotes a member that cannot accept connections', async () => {
    const [ana, ben, cat] = [await network.node('Ana'), await network.node('Ben'), await network.node('Cat')];
    network.blockIncoming(ben);
    await host(ana);
    await join(ben, ana);
    await join(cat, ana);
    await until('everybody is known', () => onlineNames(ben).length === 3 && onlineNames(cat).length === 3);
    expect(ana.active.roster.members.map((member) => member.canHost)).toEqual([true, false, true]);
    network.kill(ana);
    await until('Cat hosts and Ben follows', () => isHosting(cat) && follows(ben, cat));
  });

  it('knows a member admitted just before the host died', async () => {
    const [ana, ben, cat] = [await network.node('Ana'), await network.node('Ben'), await network.node('Cat')];
    await host(ana);
    await join(ben, ana);
    const { requestId } = await askToJoin(cat, ana);
    await ana.service.answerJoin({ requestId, accept: true, roles: [] });
    expect(onlineNames(ben)).toEqual(['Ana', 'Ben', 'Cat']);
    await until('Cat has its copy', () => cat.state.phase === 'active');
    network.kill(ana);
    await until('Ben hosts and Cat follows', () => isHosting(ben) && follows(cat, ben));
  });
});

describe('two hosts of one session', () => {
  it('lets a returning host that is alone join the session that went on', async () => {
    const [ana, ben, cat] = await trio();
    network.split([ana], [ben, cat]);
    await until('Ben hosts and Cat follows', () => isHosting(ben) && follows(cat, ben));
    expect(isHosting(ana)).toBe(true);
    await cat.service.write('add', ['c', 'After the split']);
    network.heal();
    await until('Ana follows Ben', () => follows(ana, ben));
    expect(ana.project.names()).toEqual(['After the split']);
    expect(ana.project.library.playlists).toEqual([]);
    expect(isHosting(ben)).toBe(true);
    await until('all three are online', () => onlineNames(ben).length === 3);
  });

  it('keeps the original host in a tie, and keeps the copy of the one that gives way', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    await join(ben, ana);
    network.split([ana], [ben]);
    await until('both host', () => isHosting(ana) && isHosting(ben));
    network.heal();
    await until('Ben follows Ana', () => follows(ben, ana));
    expect(ben.active.epoch).toBe(1);
    expect(ben.project.kept).toHaveLength(1);
    await ben.service.leave();
    expect(ben.state).toMatchObject({ phase: 'off', keptCopy: { name: 'Session copy' } });
  });

  it('brings the followers of the host that gives way along', async () => {
    const nodes: TestNode[] = [];
    for (const name of ['Ana', 'Ben', 'Cat', 'Dan', 'Eve']) nodes.push(await network.node(name));
    const [ana, ben, cat, dan, eve] = nodes as [TestNode, TestNode, TestNode, TestNode, TestNode];
    await host(ana);
    for (const node of [ben, cat, dan, eve]) await join(node, ana);
    await until('everybody is known', () => nodes.every((node) => onlineNames(node).length === 5));
    network.split([ana, dan, eve], [ben, cat]);
    await until('Ben hosts and Cat follows', () => isHosting(ben) && follows(cat, ben));
    await until('Ana counts three', () => onlineNames(ana).length === 3);
    network.heal();
    await until('everybody follows Ana', () => [ben, cat, dan, eve].every((node) => follows(node, ana)));
    expect(cat.active.epoch).toBe(1);
  });
});

describe('a host that was asleep', () => {
  let sleepy: SleepyNetwork;
  beforeEach(() => { sleepy = new SleepyNetwork(); });
  afterEach(() => sleepy.close());

  async function party(...names: string[]): Promise<TestNode[]> {
    const nodes: TestNode[] = [];
    for (const name of names) nodes.push(await sleepy.node(name));
    await host(nodes[0]!);
    for (const node of nodes.slice(1)) await join(node, nodes[0]!);
    await until('everybody is known', () => nodes.every((node) => onlineNames(node).length === names.length));
    return nodes;
  }

  it.each([1, 2, 3])('follows whoever carried on, and their changes stay (%i carried on)', async (others) => {
    const [ana, ben, ...rest] = await party(...['Ana', 'Ben', 'Cat', 'Dan'].slice(0, others + 1)) as [TestNode, TestNode, ...TestNode[]];
    sleepy.sleep(ana);
    await until('the others carry on', () => isHosting(ben) && rest.every((node) => follows(node, ben)));
    ben.project.add('b', 'While Ana slept');
    await pause(300);
    // Asleep, it has not noticed that anybody is gone.
    expect(onlineNames(ana)).toHaveLength(others + 1);
    sleepy.wake(ana);
    await until('Ana follows Ben', () => follows(ana, ben));
    await pause(300);
    expect(isHosting(ben) && [ana, ...rest].every((node) => follows(node, ben))).toBe(true);
    for (const node of [ana, ben, ...rest]) expect(node.project.names()).toEqual(['While Ana slept']);
    expect(ben.project.kept).toEqual([]);
  });

  it('follows whoever carried on, even if it notices the lost connections before the time that has passed', async () => {
    const [ana, ben] = await party('Ana', 'Ben') as [TestNode, TestNode];
    sleepy.sleep(ana);
    await until('Ben carries on', () => isHosting(ben));
    ben.project.add('b', 'While Ana slept');
    await pause(300);
    await sleepy.wakeToFailedConnections(ana);
    await until('Ana follows Ben', () => follows(ana, ben) && ana.project.names().length === 1);
    expect(isHosting(ben)).toBe(true);
  });

  it('goes on hosting when nobody replaced it, and can be joined again', async () => {
    const [ana, ben] = await party('Ana', 'Ben') as [TestNode, TestNode];
    sleepy.sleep(ben);
    sleepy.sleep(ana);
    await pause(700);
    sleepy.wake(ana);
    ana.project.add('a', 'Still here');
    sleepy.wake(ben);
    await until('Ben is back', () => follows(ben, ana) && ben.project.names().includes('Still here'));
    expect(ana.active.epoch).toBe(1);
    await join(await sleepy.node('Cat'), ana);
  });

  it('notices nothing when everything stood still only briefly', async () => {
    const nodes = await party('Ana', 'Ben', 'Cat') as [TestNode, TestNode, TestNode];
    const [ana, ben, cat] = nodes;
    for (const node of nodes) node.events.length = 0;
    for (let round = 0; round < 3; round += 1) {
      sleepy.holdUp(200);
      await pause(150);
    }
    expect(isHosting(ana) && follows(ben, ana) && follows(cat, ana)).toBe(true);
    for (const node of nodes) {
      expect(node.payloads('state').some((state) => (
        state.phase !== 'active' || state.connection !== 'connected' || state.roster.members.some((member) => !member.online)
      ))).toBe(false);
    }
  });
});

it('does not give way to a smaller group, just because its own members have not been heard yet', async () => {
  const sleepy = new SleepyNetwork();
  try {
    const nodes: TestNode[] = [];
    for (const name of ['Ana', 'Ben', 'Cat', 'Dan', 'Eve']) nodes.push(await sleepy.node(name));
    const [ana, ben, cat, dan, eve] = nodes as [TestNode, TestNode, TestNode, TestNode, TestNode];
    await host(ana);
    for (const node of nodes.slice(1)) await join(node, ana);
    await until('everybody is known', () => nodes.every((node) => onlineNames(node).length === 5));
    sleepy.split([ana, dan], [ben, cat, eve]);
    await until('Ben hosts the larger group', () => isHosting(ben) && follows(cat, ben) && follows(eve, ben));
    ben.project.add('b', 'Newest');
    await until('they have it', () => [cat, eve].every((node) => node.project.names().length === 1));
    // Ben is held up, and the others stay silent a little longer than that.
    for (const node of [cat, eve]) sleepy.stop(node);
    sleepy.holdUp(150);
    sleepy.heal();
    await pause(120);
    for (const node of [cat, eve]) await sleepy.resume(node, 'timers');
    await until('all follow Ben', () => [ana, cat, dan, eve].every((node) => follows(node, ben) && node.project.names().length === 1));
    expect(ben.payloads('state').every((state) => state.phase !== 'active' || state.epoch < 2 || state.roster.hostId === ben.id)).toBe(true);
  } finally {
    await sleepy.close();
  }
});

it('lets a machine in right after having been held up briefly', async () => {
  const sleepy = new SleepyNetwork();
  try {
    const [ana, ben, cat] = [await sleepy.node('Ana'), await sleepy.node('Ben'), await sleepy.node('Cat')];
    await host(ana);
    await join(ben, ana);
    cat.service.discover();
    await until('Cat sees the session', () => cat.state.phase === 'off' && cat.state.listings.length === 1);
    sleepy.stop(ben);
    sleepy.holdUp(150);
    await join(cat, ana);
  } finally {
    await sleepy.close();
  }
});

describe('ending and quitting', () => {
  it.each(['End session', 'quitting'])('takes a moment at most when a member has stopped reading: %s', async (how) => {
    const [ana, ben] = [await network.node('Ana', { timing: { lostMs: 60_000 } }), await network.node('Ben', { timing: { lostMs: 60_000 } })];
    ana.project.ballast = Array.from({ length: 200_000 }, (_, index) => row(`r${index}`, 'x'.repeat(100)));
    await host(ana);
    const { requestId } = await askToJoin(ben, ana);
    network.freeze(ben, ana);
    await ana.service.answerJoin({ requestId, accept: true, roles: [] });
    await pause(200);
    const startedAt = Date.now();
    const ended = ana.service.leave();
    await (how === 'quitting' ? ana.service.dispose() : ended);
    expect(Date.now() - startedAt).toBeLessThan(4_000);
    expect(ana.state.phase).toBe('off');
    expect(ana.project.mode).toBe('library');
  });

  it('does not wait for a host that never answers a request to join', async () => {
    const silent = net.createServer();
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as net.AddressInfo;
    network.outsiders.add(port);
    const ben = await network.node('Ben', { timing: { dialTimeoutMs: 30_000 } });
    ben.service.discover();
    const identity = createIdentity();
    network.inject(ben, encodeBeacon({
      version: SESSION_PROTOCOL_VERSION, sessionId: 'a-silent-session-1', epoch: 1, name: 'Silent', hostName: 'Zoe', hostKey: identity.publicKey, memberCount: 1, port, ended: false,
    }, identity));
    const listingId = ben.state.phase === 'off' ? ben.state.listings[0]!.id : '';
    const joining = expect(ben.service.join({ listingId })).rejects.toThrow();
    await pause(50);
    const startedAt = Date.now();
    await ben.service.dispose();
    await joining;
    expect(Date.now() - startedAt).toBeLessThan(4_000);
    silent.close();
  });
});

describe('a host whose program was stopped and goes on', () => {
  /** Stops Ana for `ms`. Whoever took over must keep hosting; if nobody did, Ana must. */
  async function stopped(others: number, ms: number, first: 'timers' | 'network'): Promise<string> {
    const sleepy = new SleepyNetwork();
    try {
      const nodes: TestNode[] = [];
      for (const name of ['Ana', 'Ben', 'Cat'].slice(0, others + 1)) nodes.push(await sleepy.node(name));
      const [ana, ...rest] = nodes as [TestNode, ...TestNode[]];
      await host(ana);
      for (const node of rest) await join(node, ana);
      await until('everybody is known', () => nodes.every((node) => onlineNames(node).length === nodes.length));
      sleepy.stop(ana);
      const resumed = pause(ms).then(() => sleepy.resume(ana, first));
      const wasTakenOver = () => rest.find((node) => node.payloads('state').some((state) => state.phase === 'active' && state.roster.hostId === node.id));
      const deadline = Date.now() + ms + 1_500;
      let edited: TestNode | undefined;
      while (Date.now() < deadline) {
        const next = !edited && wasTakenOver();
        if (next) {
          edited = next;
          next.project.add('b', 'Newest');
        }
        await pause(5);
      }
      await resumed;
      const expected = edited ?? ana;
      await until(`everybody agrees after ${ms} ms, ${first} first`, () => (
        isHosting(expected) && nodes.every((node) => node === expected || follows(node, expected))
      ));
      await until('everybody has the newest edit', () => nodes.every((node) => node.project.names().length === (edited ? 1 : 0)));
      return expected.name;
    } finally {
      await sleepy.close();
    }
  }

  // Sixteen networks on one event loop can stall the other members' heartbeats as well as Ana's.
  describe.each([1, 2])('with %i other members', (others) => {
    it.each([100, 500, 850, 900, 950, 1_000, 1_100, 2_500])('keeps the host that took over during a %i ms pause', async (ms) => {
      const hosts = await Promise.all([stopped(others, ms, 'timers'), stopped(others, ms, 'network')]);
      if (ms === 100) expect(hosts).toEqual(['Ana', 'Ana']);
      if (ms === 2_500) expect(hosts).toEqual(['Ben', 'Ben']);
    });
  });

  it('does not collect the members again from somebody who is still taking over', async () => {
    const sleepy = new SleepyNetwork();
    try {
      const [ana, ben, cat] = [await sleepy.node('Ana'), await sleepy.node('Ben'), await sleepy.node('Cat')];
      await host(ana);
      await join(ben, ana);
      await join(cat, ana);
      await until('everybody is known', () => onlineNames(ben).length === 3 && onlineNames(cat).length === 3);
      let opened!: () => void;
      ben.project.holdPromotion = new Promise((resolve) => { opened = resolve; });
      sleepy.stop(ana);
      await until('Ben is taking over', () => ben.payloads('state').some((state) => state.phase === 'active' && state.connection === 'taking-over'));
      await pause(50);
      await sleepy.resume(ana, 'network');
      await pause(300);
      opened();
      await until('both follow Ben', () => isHosting(ben) && follows(ana, ben) && follows(cat, ben));
    } finally {
      await sleepy.close();
    }
  });
});

describe('a host that gave way', () => {
  const never = new Promise<void>(() => undefined);
  let sleepy: SleepyNetwork;
  beforeEach(() => { sleepy = new SleepyNetwork(); });
  afterEach(() => sleepy.close());

  async function party(...names: string[]): Promise<TestNode[]> {
    const nodes: TestNode[] = [];
    for (const name of names) nodes.push(await sleepy.node(name));
    await host(nodes[0]!);
    for (const node of nodes.slice(1)) await join(node, nodes[0]!);
    await until('everybody is known', () => nodes.every((node) => onlineNames(node).length === names.length));
    nodes[0]!.project.add('a', 'First');
    await until('everybody has it', () => nodes.every((node) => node.project.names().length === 1));
    return nodes;
  }

  it('hosts its own library again when the new host is lost before its copy arrived', async () => {
    const [ana, ben] = await party('Ana', 'Ben') as [TestNode, TestNode];
    sleepy.sleep(ana);
    await until('Ben hosts', () => isHosting(ben));
    ben.project.holdExport = never;
    sleepy.wake(ana);
    await until('Ana gives way', () => ana.active.roster.hostId === ben.id);
    sleepy.kill(ben);
    await until('Ana hosts again', () => isHosting(ana));
    expect(ana.project.position).toEqual({ epoch: 3, seq: 1 });
    expect([ana.project.mode, ana.project.names()]).toEqual(['hosting', ['First']]);
    const cat = await join(await sleepy.node('Cat'), ana);
    ana.project.add('b', 'Second');
    await until('Cat has both', () => cat.project.names().length === 2);
  });

  it('hosts its copy again if it had taken over itself', async () => {
    const [ana, ben, cat] = await party('Ana', 'Ben', 'Cat') as [TestNode, TestNode, TestNode];
    sleepy.sleep(ana);
    await until('Ben hosts', () => isHosting(ben) && follows(cat, ben));
    ben.project.add('b', 'Second');
    await until('Cat has it', () => cat.project.names().length === 2);
    sleepy.sleep(ben);
    await until('Cat hosts', () => isHosting(cat));
    cat.project.holdExport = never;
    sleepy.wake(ben);
    await until('Ben gives way', () => ben.active.roster.hostId === cat.id);
    sleepy.kill(cat);
    await until('Ben hosts again', () => isHosting(ben));
    expect(ben.project.position).toEqual({ epoch: 4, seq: 2 });
    expect([ben.project.mode, ben.project.names()]).toEqual(['hosting', ['First', 'Second']]);
  });

  it('hosts the new copy when the new host is lost while that is being opened', async () => {
    const [ana, ben] = await party('Ana', 'Ben') as [TestNode, TestNode];
    sleepy.sleep(ana);
    await until('Ben hosts', () => isHosting(ben));
    ben.project.add('b', 'Second');
    let closed!: () => void;
    ana.project.holdClose = new Promise((resolve) => { closed = resolve; });
    sleepy.wake(ana);
    await until('Ana puts its own project away', () => ana.project.mode === 'closed');
    sleepy.kill(ben);
    await pause(600);
    closed();
    await until('Ana hosts', () => isHosting(ana));
    expect([ana.project.mode, ana.project.names()]).toEqual(['hosting', ['First', 'Second']]);
  });
});

it('keeps the show against a host that wakes, even if it was held up itself just before its last member went', async () => {
  const sleepy = new SleepyNetwork();
  try {
    const [ana, ben, cat] = [await sleepy.node('Ana'), await sleepy.node('Ben'), await sleepy.node('Cat')];
    await host(ana);
    await join(ben, ana);
    await join(cat, ana);
    await until('everybody is known', () => onlineNames(ben).length === 3 && onlineNames(cat).length === 3);
    sleepy.sleep(ana);
    await until('Ben hosts', () => isHosting(ben) && follows(cat, ben));
    ben.project.add('b', 'Newest');
    sleepy.sleep(cat);
    sleepy.holdUp(150);
    await pause(1_200);
    sleepy.wake(ana);
    await until('Ana follows Ben', () => follows(ana, ben) && ana.project.names().length === 1);
    expect(isHosting(ben)).toBe(true);
  } finally {
    await sleepy.close();
  }
});

it('is not taken for held up because it was asked something while it was still taking over', async () => {
  const sleepy = new SleepyNetwork();
  try {
    const [ana, ben, cat] = [await sleepy.node('Ana'), await sleepy.node('Ben'), await sleepy.node('Cat')];
    await host(ana);
    await join(ben, ana);
    await join(cat, ana);
    await until('everybody is known', () => onlineNames(ben).length === 3 && onlineNames(cat).length === 3);
    let opened!: () => void;
    ben.project.holdPromotion = new Promise((resolve) => { opened = resolve; });
    sleepy.sleep(ana);
    await until('Ben is taking over', () => ben.payloads('state').some((state) => state.phase === 'active' && state.connection === 'taking-over'));
    // Cat asks who hosts, and is gone before the project is ready.
    await pause(150);
    sleepy.sleep(cat);
    opened();
    await until('Ben hosts', () => isHosting(ben));
    ben.project.add('b', 'Newest');
    // Longer than Cat is expected back.
    await pause(1_500);
    sleepy.wake(ana);
    await until('Ana follows Ben', () => follows(ana, ben) && ana.project.names().length === 1);
    expect(isHosting(ben)).toBe(true);
  } finally {
    await sleepy.close();
  }
});

describe('the list of sessions', () => {
  const names = (node: TestNode): string[] => (node.state.phase === 'off' ? node.state.listings.map((listing) => listing.name) : []);
  const isGoodbye = (data: Uint8Array): boolean => decodeBeaconDatagram(data)?.ended ?? false;

  it('drops a session when it ends, and shows only the next one of the same host', async () => {
    const [ana, ben, cat] = [await network.node('Ana'), await network.node('Ben'), await network.node('Cat')];
    await host(ana);
    cat.service.discover();
    await join(ben, ana);
    await until('Cat sees it', () => names(cat).length === 1);
    const old = network.beacons.filter(({ from }) => from === ana);
    await ana.service.leave();
    await until('Ben is out', () => ben.state.phase === 'off');
    expect([names(ben), names(cat)]).toEqual([[], []]);
    await ana.service.start({ name: 'Second' });
    // Somebody plays the first session's announcements again.
    for (const { data } of old) for (const node of [ben, cat]) network.inject(node, data);
    await until('both see the second', () => names(ben).length > 0 && names(cat).length > 0);
    expect([names(ben), names(cat)]).toEqual([['Second'], ['Second']]);
  });

  it('manages without the goodbye: members are told, others see the newest session of a host', async () => {
    network.isLost = isGoodbye;
    const [ana, ben, cat] = [await network.node('Ana'), await network.node('Ben'), await network.node('Cat')];
    await host(ana);
    cat.service.discover();
    await join(ben, ana);
    await ana.service.leave();
    await until('Ben is out', () => ben.state.phase === 'off');
    expect(names(ben)).toEqual([]);
    expect(names(cat)).toEqual(['Sunday']);
    await ana.service.start({ name: 'Second' });
    await until('Cat sees the second', () => names(cat).includes('Second'));
    expect(names(cat)).toEqual(['Second']);
  });

  it('says goodbye when the host quits too', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    await host(ana);
    ben.service.discover();
    await until('Ben sees it', () => names(ben).length === 1);
    await ana.service.dispose();
    expect(names(ben)).toEqual([]);
  });

  it('cannot be emptied by a stranger for longer than a moment', async () => {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben', { timing: { listingExpiryMs: 10_000 } })];
    await host(ana);
    ben.service.discover();
    await until('Ben sees it', () => names(ben).length === 1);
    const genuine = decodeBeaconDatagram(network.beacons.find(({ from, data }) => from === ana && decodeBeaconDatagram(data))!.data)!;
    let vanished = 0;
    let wasThere = true;
    const look = () => {
      const isThere = names(ben).includes('Sunday');
      if (wasThere && !isThere) vanished += 1;
      wasThere = isThere;
    };
    for (let round = 0; round < 30; round += 1) {
      const stranger = createIdentity();
      // From the same place under another session, and as the end of this one.
      network.inject(ben, encodeBeacon({ ...genuine, hostKey: stranger.publicKey, sessionId: `a-forged-session-${round}`, name: 'Forged' }, stranger));
      network.inject(ben, encodeBeacon({ ...genuine, hostKey: stranger.publicKey, ended: true }, stranger));
      look();
      await pause(50);
      look();
    }
    // Once, until the next real announcement.
    expect(vanished).toBeLessThanOrEqual(1);
    expect(names(ben)).toContain('Sunday');
  });

  it('says quickly why a session that is gone cannot be joined', async () => {
    network.isLost = isGoodbye;
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben', { timing: { dialTimeoutMs: 1_500, listingExpiryMs: 10_000 } })];
    await host(ana);
    ben.service.discover();
    await until('Ben sees it', () => names(ben).length === 1);
    const genuine = network.beacons.find(({ from, data }) => from === ana && decodeBeaconDatagram(data))!.data;
    await ana.service.leave();
    const listingId = ben.state.phase === 'off' ? ben.state.listings[0]!.id : '';
    await expect(ben.service.join({ listingId })).rejects.toThrow('has ended');
    expect(ben.state).toMatchObject({ phase: 'off', lastEnd: { reason: 'not-joined', message: expect.stringContaining('has ended') } });

    // Announced from several addresses, none of which answers.
    const silent = await Promise.all([1, 2, 3].map(async () => {
      const server = net.createServer();
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return server;
    }));
    const identity = createIdentity();
    for (const server of silent) {
      const { port } = server.address() as net.AddressInfo;
      network.outsiders.add(port);
      network.inject(ben, encodeBeacon({ ...decodeBeaconDatagram(genuine)!, sessionId: 'a-silent-session-1', name: 'Silent', hostKey: identity.publicKey, port }, identity));
    }
    const silentId = ben.state.phase === 'off' ? ben.state.listings.find((listing) => listing.name === 'Silent')!.id : '';
    const startedAt = Date.now();
    await expect(ben.service.join({ listingId: silentId })).rejects.toThrow('has ended');
    // One after the other would take 4.5 seconds.
    expect(Date.now() - startedAt).toBeLessThan(3_500);
    for (const server of silent) server.close();
  });
});

describe('inviting', () => {
  const personOf = (host: TestNode, name: string) => until(`${host.name} sees ${name}`, () => (
    host.active.people.find((person) => person.name === name && person.status === 'available')
  ));
  const invited = (node: TestNode) => until(`${node.name} is invited`, () => node.state.phase === 'off' && node.state.invites[0]);

  async function pair(): Promise<[TestNode, TestNode]> {
    const [ana, ben] = [await network.node('Ana'), await network.node('Ben')];
    ben.service.discover();
    await host(ana);
    return [ana, ben];
  }

  it('lets somebody invited straight in, with what the host chose', async () => {
    const [ana, ben] = await pair();
    const { id } = await personOf(ana, 'Ben');
    ana.service.invite({ personIds: [id], roles: ['show', 'automation'] });
    expect(ana.active.invitations).toEqual([{ personId: id, name: 'Ben', status: 'waiting' }]);

    const invite = await invited(ben);
    expect(invite).toMatchObject({ sessionName: 'Sunday', hostName: 'Ana' });
    await ben.service.join({ listingId: invite.listingId });
    await until('Ben is in', () => ben.state.phase === 'active' && ben.active.roster.owners.show === ben.id);
    expect(ben.active.roster.owners).toMatchObject({ stream: ana.id, automation: ben.id });
    expect(ana.active.invitations).toEqual([]);
    expect(ana.payloads('state').some((state) => state.phase === 'active' && state.joinRequests.length > 0)).toBe(false);
    await until('Ben is no longer somebody to invite', () => ana.active.people.length === 0);
  });

  it('tells the host when somebody declines, and does not ask again until invited again', async () => {
    const [ana, ben] = await pair();
    const { id } = await personOf(ana, 'Ben');
    ana.service.invite({ personIds: [id], roles: [] });
    // The first answer is lost.
    const { isLost } = network;
    network.isLost = (data) => Buffer.from(data).toString('latin1', 0, 4) === 'LCD1';
    ben.service.declineInvite({ inviteId: (await invited(ben)).id });
    network.isLost = isLost;
    await until('Ana knows', () => ana.active.invitations[0]?.status === 'declined');
    await pause(100);
    expect(ben.state).toMatchObject({ phase: 'off', invites: [] });

    ana.service.invite({ personIds: [id], roles: [] });
    expect(ana.active.invitations).toEqual([{ personId: id, name: 'Ben', status: 'waiting' }]);
    await invited(ben);
  });

  it('takes an invitation back, after which joining has to be approved', async () => {
    const [ana, ben] = await pair();
    const { id } = await personOf(ana, 'Ben');
    ana.service.invite({ personIds: [id], roles: ['show'] });
    await invited(ben);
    ana.service.cancelInvite({ personId: id });
    await until('the invitation is gone', () => ben.state.phase === 'off' && ben.state.invites.length === 0);
    await askToJoin(ben, ana);
    expect(ana.active.roster.members).toHaveLength(1);
  });

  it('lets in somebody who was already asking', async () => {
    const [ana, ben] = await pair();
    const { id } = await personOf(ana, 'Ben');
    await askToJoin(ben, ana);
    ana.service.invite({ personIds: [id], roles: [] });
    await until('Ben is in', () => ben.state.phase === 'active');
  });

  it('is not possible for somebody in a session, who is not shown any invitation either', async () => {
    const [ana, ben] = await pair();
    const { id } = await personOf(ana, 'Ben');
    await ben.service.start({ name: 'Other' });
    const busy = await until('Ana sees that Ben is busy', () => ana.active.people.find((person) => person.status === 'in-session'));
    expect(busy).toMatchObject({ id, name: 'Ben' });
    expect(() => ana.service.invite({ personIds: [id], roles: [] })).toThrow('Ben is in a session already.');
    expect(() => ana.service.invite({ personIds: ['nobody'], roles: [] })).toThrow('no longer on this network');
    expect(() => network.nodes[1]!.service.cancelInvite({ personId: id })).not.toThrow();
  });

  it('is only for the host', async () => {
    const [ana, ben] = await pair();
    await join(ben, ana);
    expect(ben.active).toMatchObject({ people: [], invitations: [] });
    expect(() => ben.service.invite({ personIds: ['x'], roles: [] })).toThrow('Only the host');
  });
});
