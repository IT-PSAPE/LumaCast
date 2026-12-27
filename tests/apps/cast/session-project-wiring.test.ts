import './fixtures/ipc-harness';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { SESSION_EVENTS, SESSION_OFF, type SessionProjectChange, type SessionState } from '@lumacast/protocol';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionService } from '../../../apps/cast/main/session/service-contract';
import { type Machine, liveState, machine, pngBytes, wired } from './session-project-harness';
import { FAST, until } from './session-net-harness';

const roster = (hostId: string) => ({ hostId, members: [], owners: {} });
const active = (hostId: string) => ({ phase: 'active', sessionName: 'Easter', selfId: 'me', roster: roster(hostId) }) as unknown as SessionState;
const joining = (stage: 'waiting' | 'copying') => ({ phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Easter', hostName: 'Host', code: null, stage }) as SessionState;

describe('between the session and the main window', () => {
  it('lets go of the Stream shortcuts once per session it follows, before the window hears of it', async () => {
    const { onEvent, log, onFollowHost } = await wired();
    const state = (next: SessionState) => onEvent('state', next);
    state(joining('waiting'));
    expect(onFollowHost).not.toHaveBeenCalled();
    state(joining('copying'));
    expect(log.slice(-2)).toEqual([['follow'], [SESSION_EVENTS.state, joining('copying')]]);
    state(active('host'));
    state(active('host'));
    expect(onFollowHost).toHaveBeenCalledOnce();
    // Taking over makes this machine the host.
    state(active('me'));
    state(SESSION_OFF);
    state(active('host'));
    expect(onFollowHost).toHaveBeenCalledTimes(2);
  });

  it('keeps them on the host, and when a join is declined', async () => {
    const { onEvent, onFollowHost } = await wired();
    const state = (next: SessionState) => onEvent('state', next);
    state(active('me'));
    state(active('me'));
    state(SESSION_OFF);
    state(joining('waiting'));
    state(SESSION_OFF);
    expect(onFollowHost).not.toHaveBeenCalled();
  });

  it('masks sources in changes, on the host too', async () => {
    const { here, project, onEvent, log } = await wired();
    await here.library.createMediaAsset({ name: 'gone', type: 'image', src: `${here.root}/gone.png` });
    await project.beginHosting('session', 1);
    const seen: SessionProjectChange[] = [];
    project.onChange((change) => { seen.push(change); onEvent('project', change); });
    const asset = (await here.library.getSnapshot()).mediaAssets[0]!;
    await here.repo.applyPatch({ version: 0, upserts: { mediaAssets: [{ ...asset, name: 'renamed' }] }, deletes: {} });
    expect(seen).toHaveLength(1);
    const [channel, change] = log.at(-1)! as [string, SessionProjectChange & { kind: 'patch' }];
    expect(channel).toBe(SESSION_EVENTS.project);
    expect(change).toMatchObject({ kind: 'patch', seq: 1, epoch: 1 });
    expect(JSON.stringify(change)).not.toContain(here.root);
    // The token is for other machines; the window gets what it would get outside a session.
    expect(JSON.stringify(change)).not.toContain('session-source:');
  });

  it('stops the network before it puts the copy away', async () => {
    const { here, sessions, service, project } = await wired();
    await project.beginHosting('session', 1);
    service.dispose.mockImplementation(async () => { expect(here.router.isLibrary).toBe(false); });
    await sessions.dispose();
    expect(service.dispose).toHaveBeenCalledOnce();
    expect(here.router.isOpen).toBe(false);
  });
});

/** The real network side on the loopback address, over the real project side. */
async function online(machines: Machine[]): Promise<SessionService[]> {
  const receivers = new Map<number, (data: Uint8Array, address: string) => void>();
  const { createSessionService } = await import('../../../apps/cast/main/session/service');
  return machines.map((each, index) => {
    const service = createSessionService({
      userDataPath: each.root, project: each.project, isBroadcasting: () => false,
      // As `startSessions` does: the library stays closed until the operator is told that the session is over.
      onEvent: (event, payload) => {
        if (event !== 'state') return;
        each.session.shown = (payload as SessionState).phase !== 'off';
        if (!each.session.shown) each.project.openLibrary();
      },
      bindAddress: '127.0.0.1', port: 0, localAddresses: () => ['127.0.0.1'],
      // The app's own limit: a busy machine can go quiet for longer than FAST allows, with the project's real files behind it.
      timing: { ...FAST, lostMs: 4_000 },
      connect: (port) => net.connect(port, '127.0.0.1'),
      discovery: {
        listen: (receive) => { receivers.set(index, receive); },
        send: (data) => { for (const [to, receive] of receivers) if (to !== index) receive(data, '127.0.0.1'); },
        close: () => { receivers.delete(index); },
      },
    });
    each.network.write.mockImplementation((...args) => service.write(...args));
    each.network.uploadMedia.mockImplementation((...args) => service.uploadMedia(...args));
    each.network.fetchMedia.mockImplementation((...args) => service.fetchMedia(...args));
    onTestFinished(async () => { await service.dispose(); await each.project.dispose(); });
    return service;
  });
}

it('works over a real connection: joining, editing, files both ways, and a takeover', async () => {
  const [host, client] = [await machine('host'), await machine('client')];
  const shared = host.libraryFile(pngBytes('from the host'));
  await host.repo.createMediaAsset({ name: 'shared', type: 'image', src: shared.src });
  const [hosting, joiningService] = await online([host, client]) as [SessionService, SessionService];
  await hosting.start({ name: 'Sunday' });
  joiningService.discover();
  const listing = await until('the session is listed', () => {
    const state = joiningService.getState();
    return state.phase === 'off' && state.listings[0];
  });
  await joiningService.join({ listingId: listing.id });
  const request = await until('the host is asked', () => {
    const state = hosting.getState();
    return state.phase === 'active' && state.joinRequests[0];
  });
  await hosting.answerJoin({ requestId: request.id, accept: true, roles: [] });
  await until('the client is in', () => joiningService.getState().phase === 'active');

  // The host's file is copied over in the background, and the client's goes up before its write.
  await vi.waitFor(async () => expect(await client.project.libraryFile(shared.fileName)).not.toBeNull(), 5_000);
  const mine = client.libraryFile(pngBytes('from the client'));
  await client.repo.createMediaAsset({ name: 'mine', type: 'image', src: mine.src });
  expect(fs.existsSync(path.join(host.root, 'media', mine.fileName))).toBe(true);
  await host.repo.createPlaylist('Songs');
  await vi.waitFor(async () => expect(await client.repo.getSnapshot()).toEqual(await host.repo.getSnapshot()), 5_000);

  hosting.publishLive(liveState());
  await hosting.dispose();
  await until('the client has taken over', () => {
    const state = joiningService.getState();
    return state.phase === 'active' && state.roster.hostId === state.selfId && state.connection === 'connected';
  });
  await client.repo.createPlaylist('After the takeover');
  expect((await client.repo.getSnapshot()).playlists.map((row) => row.name).sort()).toEqual(['After the takeover', 'Songs']);
  expect((await host.library.getSnapshot()).playlists.map((row) => row.name)).toEqual(['Songs']);

  await joiningService.leave();
  await until('the session is over', () => joiningService.getState().phase === 'off');
  expect(client.router.isLibrary).toBe(true);
  expect((await client.repo.getSnapshot()).playlists).toEqual([]);
  expect(await client.project.keptCopies()).toMatchObject([{ name: 'Sunday' }]);
}, 30_000);
