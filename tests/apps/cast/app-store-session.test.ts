// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestRepository, type TestRepositoryHandle } from '@lumacast/persistence-sqlite';
import {
  SESSION_OFF, type AppSnapshot, type SessionLiveState, type SessionProjectChange, type SessionState, type SnapshotPatch,
} from '@lumacast/protocol';
import { assertLiveEditAllowed } from '../../../apps/cast/main/session/project/live-guard';

type PatchChange = Extract<SessionProjectChange, { kind: 'patch' }>;

let database: TestRepositoryHandle;
let repo: TestRepositoryHandle['repository'];
let log: PatchChange[];
let epoch: number;
let ownLibrary: AppSnapshot | null;

/** What the host's main process does with a write: numbers what was committed. */
function commit(patch: SnapshotPatch): SnapshotPatch {
  const changes = [...Object.values(patch.upserts), ...Object.values(patch.deletes)].some((rows) => rows?.length);
  if (!changes) return patch;
  const seq = log.length + 1;
  const stamped = { ...patch, version: seq };
  log.push({ epoch, seq, kind: 'patch', patch: stamped });
  return stamped;
}

const active = (selfId: string, hostId = 'host'): SessionState => ({
  phase: 'active', sessionId: 'session', sessionName: 'Sunday', epoch, selfId,
  roster: { hostId, members: [], owners: { show: hostId, stream: hostId, automation: hostId } },
  connection: 'connected', joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0,
});
const joining: SessionState = { phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Sunday', hostName: 'Desk', code: null, stage: 'copying' };
const reset = (): SessionProjectChange => ({ epoch, seq: log.length, kind: 'reset', snapshot: repo.getSnapshot() });

/** One machine: its own store module, and its own place in the change stream. */
async function machine(selfId = 'host') {
  vi.resetModules();
  const module = await import('../../../apps/cast/renderer/contexts/app-store');
  const { setSessionNotifier } = await import('../../../apps/cast/renderer/contexts/session/session-store');
  const said: string[] = [];
  setSessionNotifier((reason) => said.push(reason));
  const state = module.useAppStore.getState;
  const cast = state();
  let position = log.length;
  await cast.retrySnapshotLoad();
  if (selfId !== 'host') {
    cast.handleSessionState(joining);
    cast.handleSessionProject(reset());
  }
  cast.handleSessionState(active(selfId));
  return {
    cast, state, module, said,
    deliver() {
      while (position < log.length) cast.handleSessionProject(log[position++]);
    },
    /** Runs a store action, delivering its change after the result has come back. */
    async run<T>(action: () => Promise<T>): Promise<T> {
      const pending = action();
      void pending.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve));
      this.deliver();
      return pending;
    },
    playlists: () => state().snapshot!.playlists.map((playlist) => playlist.name),
  };
}
type Machine = Awaited<ReturnType<typeof machine>>;
const rename = (at: Machine, id: string, name: string, batchId?: string) => (
  at.run(() => at.cast.mutatePatch(async () => commit(repo.renamePlaylist(id, name)), { batchId }))
);
const saved = () => repo.getSnapshot().playlists.map((playlist) => playlist.name);

let one: string;
let two: string;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  database = createTestRepository({ seed: false });
  repo = database.repository;
  one = repo.createPlaylist('One').upserts.playlists![0].id;
  two = repo.createPlaylist('Two').upserts.playlists![0].id;
  log = [];
  epoch = 1;
  ownLibrary = null;
  vi.stubGlobal('castApi', {
    getSnapshot: async () => ownLibrary ?? repo.getSnapshot(),
    applySnapshotPatch: async (patch: SnapshotPatch) => commit(repo.applyPatch(patch)),
    restoreFromSnapshot: vi.fn(async () => { throw new Error('Blocked in a session'); }),
  });
});
afterEach(() => {
  database.close();
  database.cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('one order for everyone', () => {
  it.each(['result first', 'change first'])('converges when two operators edit the same row, %s', async (order) => {
    const [a, b] = [await machine('a'), await machine('b')];
    let answerA!: () => void;
    const editA = a.cast.mutatePatch(async () => {
      const patch = commit(repo.renamePlaylist(one, 'From A'));
      if (order === 'change first') await new Promise<void>((resolve) => { answerA = resolve; });
      return patch;
    });
    const editB = b.cast.mutatePatch(async () => commit(repo.renamePlaylist(one, 'From B')));
    await new Promise((resolve) => setTimeout(resolve));
    expect(a.playlists()).toEqual(['One', 'Two']);
    a.deliver();
    b.deliver();
    answerA?.();
    await Promise.all([editA, editB]);
    expect(a.playlists()).toEqual(['From B', 'Two']);
    expect(a.state().snapshot).toEqual(b.state().snapshot);
    expect(a.state().snapshot).toEqual(repo.getSnapshot());

    // The later edit stands. A has nothing left to undo, and is not stuck on it.
    await a.run(a.cast.undo);
    expect(a.state()).toMatchObject({ canUndo: false, statusText: 'Undo skipped, the project has changed since' });
    expect(saved()).toEqual(['From B', 'Two']);
    await b.run(b.cast.undo);
    expect(saved()).toEqual(['From A', 'Two']);
  });

  it('undoes and redoes an edit whose change arrived before its result', async () => {
    const a = await machine();
    await a.cast.mutatePatch(async () => {
      const patch = commit(repo.renamePlaylist(one, 'Edited'));
      a.deliver();
      return patch;
    });
    expect(a.state().undoLabel).toBe('Undo rename playlist');
    await a.run(a.cast.undo);
    expect([a.playlists(), saved()]).toEqual([['One', 'Two'], ['One', 'Two']]);
    await a.run(a.cast.redo);
    expect([a.playlists(), saved()]).toEqual([['Edited', 'Two'], ['Edited', 'Two']]);
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['One', 'Two']);
  });

  it('applies each change once and in order, however they arrive', async () => {
    const a = await machine('a');
    const seen: Array<number | null> = [];
    a.module.subscribeAppliedSessionSeq(() => seen.push(a.module.getAppliedSessionSeq()));
    for (const name of ['1', '2', '3']) commit(repo.renamePlaylist(one, name));
    a.cast.handleSessionProject(log[2]);
    a.cast.handleSessionProject(log[1]);
    expect(a.playlists()[0]).toBe('One');
    expect(a.module.hasSessionContent(1)).toBe(false);
    a.cast.handleSessionProject(log[0]);
    expect(a.playlists()[0]).toBe('3');
    a.cast.handleSessionProject(log[0]);
    expect(a.playlists()[0]).toBe('3');
    expect(a.module.getAppliedSessionSeq()).toBe(3);
    expect(a.module.hasSessionContent(3)).toBe(true);
    expect(seen.at(-1)).toBe(3);
  });

  it('keeps changes that arrive while the project is loading', async () => {
    const a = await machine();
    const before = repo.getSnapshot();
    let answer!: (snapshot: AppSnapshot) => void;
    vi.stubGlobal('castApi', { getSnapshot: () => new Promise((resolve) => { answer = resolve; }) });
    const loading = a.cast.retrySnapshotLoad();
    commit(repo.renamePlaylist(one, 'Meanwhile'));
    a.deliver();
    answer(before);
    await loading;
    expect(a.playlists()).toEqual(['Meanwhile', 'Two']);
  });

  it('settles a write that changed nothing without waiting or adding history', async () => {
    const a = await machine();
    await a.cast.mutatePatch(async () => commit({ version: 9, upserts: {}, deletes: {} }));
    expect(a.state().canUndo).toBe(false);
  });

  it('takes only a thumbnail from work done on this machine', async () => {
    const asset = repo.createMediaAsset({ name: 'Photo', type: 'image', src: 'photo.png' }).upserts.mediaAssets![0];
    const a = await machine();
    await a.run(() => a.cast.mutatePatch(async () => commit(repo.applyPatch({
      version: 0, upserts: { mediaAssets: [{ ...asset, name: 'Renamed' }] }, deletes: {},
    }))));
    await a.cast.applyPatchLocally({ version: 0, upserts: { mediaAssets: [{ ...asset, thumbnailSrc: 'thumb' }] }, deletes: {} });
    expect(a.state().snapshot!.mediaAssets[0]).toMatchObject({ name: 'Renamed', thumbnailSrc: 'thumb' });
  });
});

describe('undo with other operators', () => {
  it('undoes two edits of one row one at a time, and redoes them', async () => {
    const a = await machine();
    await rename(a, one, 'First');
    await rename(a, one, 'Second');
    for (const expected of ['First', 'One']) {
      await a.run(a.cast.undo);
      expect([a.playlists()[0], saved()[0]]).toEqual([expected, expected]);
    }
    for (const expected of ['First', 'Second']) {
      await a.run(a.cast.redo);
      expect([a.playlists()[0], saved()[0]]).toEqual([expected, expected]);
    }
    expect(a.state()).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('undoes an assistant\'s import without touching what another operator did since', async () => {
    const { runAgentMutation } = await import('../../../apps/cast/renderer/application/agent/agent-mutation');
    const presentationId = repo.createPresentation('Welcome').upserts.presentations![0].id;
    const manifest = repo.exportBundle({ itemIds: [presentationId], themeIds: [], overlayIds: [], stageIds: [], automationIds: [], includeMedia: false });
    const a = await machine('a');
    const titles = () => repo.getSnapshot().presentations.length;
    await a.run(() => runAgentMutation(a.cast, 'project.importBundle', 'turn', async () => {
      const answer = repo.finalizeImportBundle(manifest, {
        decisions: [{ key: `presentation:${presentationId}`, action: 'keep-both' }], connections: [],
      });
      return { ...answer, patch: commit(answer.patch) };
    }));
    expect([titles(), a.state().snapshot!.presentations.length, a.state().canUndo]).toEqual([2, 2, true]);
    commit(repo.renamePlaylist(one, 'Theirs'));
    a.deliver();
    await a.run(a.cast.undo);
    expect([titles(), saved()]).toEqual([1, ['Theirs', 'Two']]);
    expect(a.state().snapshot).toEqual(repo.getSnapshot());
    expect(window.castApi.restoreFromSnapshot).not.toHaveBeenCalled();
  });

  it('leaves another operator\'s row alone when undoing a batch', async () => {
    const [a, b] = [await machine('a'), await machine('b')];
    await rename(a, one, 'Batch 1', 'batch');
    b.deliver();
    await rename(b, two, 'From B');
    a.deliver();
    await rename(a, one, 'Batch 2', 'batch');
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['One', 'From B']);
    expect(a.playlists()).toEqual(['One', 'From B']);
    expect(a.state().canUndo).toBe(false);
    await a.run(a.cast.redo);
    expect(saved()).toEqual(['Batch 2', 'From B']);
  });

  it('undoes the rest of a batch when another operator changed part of it', async () => {
    const [a, b] = [await machine('a'), await machine('b')];
    await rename(a, one, 'Mine', 'batch');
    await rename(a, two, 'Also mine', 'batch');
    b.deliver();
    await rename(b, two, 'Theirs');
    a.deliver();
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['One', 'Theirs']);
  });

  it('drops an undo that would delete something another operator now uses', async () => {
    const [a, b] = [await machine('a'), await machine('b')];
    await rename(a, one, 'Renamed');
    let item = '';
    await a.run(() => a.cast.mutatePatch(async () => {
      const created = repo.createItem({ type: 'presentation', name: 'Welcome' } as Parameters<typeof repo.createItem>[0]);
      item = created.itemId;
      return commit(created.patch);
    }));
    b.deliver();
    await b.run(() => b.cast.mutatePatch(async () => commit(repo.addItemToPlaylist(two, { type: 'presentation', id: item }))));
    a.deliver();
    await a.run(a.cast.undo);
    expect(repo.getSnapshot()).toMatchObject({ presentations: [{ id: item }], playlistEntries: [{ playlistId: two }] });
    expect(a.state().snapshot).toEqual(repo.getSnapshot());
    // The entry below it still works.
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['One', 'Two']);
    expect(a.state().canUndo).toBe(false);
  });

  it('does not bring back a row whose parent another operator deleted', async () => {
    const separator = repo.createSeparator(two, 'Songs').upserts.playlistEntries![0].id;
    const [a, b] = [await machine('a'), await machine('b')];
    await a.run(() => a.cast.mutatePatch(async () => commit(repo.removePlaylistRow(separator))));
    b.deliver();
    await b.run(() => b.cast.mutatePatch(async () => commit(repo.deletePlaylist(two))));
    a.deliver();
    await a.run(a.cast.undo);
    expect(a.state()).toMatchObject({ canUndo: false, statusText: 'Undo skipped, the project has changed since' });
    expect(a.state().snapshot).toEqual(repo.getSnapshot());
  });
});

describe('sessions starting and ending', () => {
  it('clears history when a session starts, resets and ends', async () => {
    const a = await machine('a');
    const edits = async () => {
      await rename(a, one, `Edit ${log.length}`);
      await rename(a, one, `Edit ${log.length}`);
      await a.run(a.cast.undo);
      expect(a.state()).toMatchObject({ canUndo: true, canRedo: true });
    };
    const cleared = { canUndo: false, canRedo: false };
    await edits();
    a.cast.handleSessionProject(reset());
    expect(a.state()).toMatchObject(cleared);
    await edits();
    a.cast.handleSessionState(SESSION_OFF);
    expect(a.state()).toMatchObject(cleared);

    vi.resetModules();
    const { useAppStore } = await import('../../../apps/cast/renderer/contexts/app-store');
    const own = useAppStore.getState();
    await own.retrySnapshotLoad();
    own.handleSessionState(SESSION_OFF);
    await own.mutatePatch(async () => repo.renamePlaylist(two, 'Before'));
    expect(useAppStore.getState().canUndo).toBe(true);
    own.handleSessionState(active('host'));
    expect(useAppStore.getState()).toMatchObject(cleared);
  });

  it('numbers a new host\'s changes from the reset that comes before the session is active', async () => {
    vi.resetModules();
    const { useAppStore, getAppliedSessionSeq } = await import('../../../apps/cast/renderer/contexts/app-store');
    const own = useAppStore.getState();
    await own.retrySnapshotLoad();
    own.handleSessionState(SESSION_OFF);
    own.handleSessionProject(reset());
    commit(repo.renamePlaylist(one, 'While starting'));
    own.handleSessionProject(log[0]);
    own.handleSessionState(active('host'));
    expect(getAppliedSessionSeq()).toBe(1);
    expect(useAppStore.getState().snapshot).toEqual(repo.getSnapshot());
  });

  it('shows its own library again after a host stepped down to follow another', async () => {
    const a = await machine('host');
    epoch = 2;
    a.cast.handleSessionProject(reset());
    a.cast.handleSessionState(active('host', 'b'));
    ownLibrary = { ...repo.getSnapshot(), playlists: [] };
    a.cast.handleSessionState(SESSION_OFF);
    await vi.waitFor(() => expect(a.playlists()).toEqual([]));
  });

  it('returns to this machine\'s own library on leaving, with ordinary undo', async () => {
    const a = await machine('a');
    ownLibrary = { ...repo.getSnapshot(), playlists: [{ ...repo.getSnapshot().playlists[0], name: 'My own' }] };
    a.cast.handleSessionState(SESSION_OFF);
    await vi.waitFor(() => expect(a.playlists()).toEqual(['My own']));
    expect(a.module.getAppliedSessionSeq()).toBeNull();
    const [row] = ownLibrary.playlists;
    await a.cast.mutatePatch(async () => ({ version: 70, upserts: { playlists: [{ ...row, name: 'Edited' }] }, deletes: {} }));
    expect(a.playlists()).toEqual(['Edited']);
    expect(a.state().canUndo).toBe(true);
  });

  it.each(['refused', 'session over'])('rejects a write that is %s and leaves the queue working', async (how) => {
    const a = await machine('a');
    const write = a.cast.mutatePatch(async () => {
      if (how === 'refused') throw new Error('The host refused');
      return commit(repo.renamePlaylist(one, 'Never arrives'));
    });
    const next = a.cast.mutatePatch(async () => commit({ version: 0, upserts: {}, deletes: {} }));
    void write.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve));
    if (how === 'session over') a.cast.handleSessionState(SESSION_OFF);
    await expect(write).rejects.toThrow(how === 'refused' ? 'The host refused' : 'The session changed');
    // The next one was meant for the session as well.
    if (how === 'refused') await expect(next).resolves.toBeTruthy();
    else await expect(next).rejects.toThrow('The project changed');
    expect(a.state().canUndo).toBe(false);
  });

  it('reads the project again when a change never arrives', async () => {
    const a = await machine('a');
    vi.useFakeTimers();
    const write = a.cast.mutatePatch(async () => commit(repo.renamePlaylist(one, 'Lost on the way')));
    await vi.advanceTimersByTimeAsync(10_000);
    await write;
    expect(a.playlists()).toEqual(['Lost on the way', 'Two']);
  });

  it('never applies a write to the project that replaced the one it was made in', async () => {
    const a = await machine('a');
    let answer!: () => void;
    const write = a.cast.mutatePatch(async () => {
      const patch = repo.renamePlaylist(one, 'In the session');
      await new Promise<void>((resolve) => { answer = resolve; });
      return patch;
    });
    await new Promise((resolve) => setTimeout(resolve));
    ownLibrary = { ...repo.getSnapshot(), playlists: [] };
    a.cast.handleSessionState(SESSION_OFF);
    answer();
    await write;
    await vi.waitFor(() => expect(a.playlists()).toEqual([]));
    expect(a.state().canUndo).toBe(false);
  });

  it('carries on after a takeover, on the new host and on everyone else', async () => {
    const [a, b] = [await machine('a'), await machine('b')];
    await rename(a, one, 'Before');
    b.deliver();
    epoch = 2;
    a.cast.handleSessionState(active('a', 'a'));
    expect(a.state().canUndo).toBe(false);
    expect(a.module.hasSessionContent(1)).toBe(true);
    b.cast.handleSessionState(active('b', 'a'));
    expect(b.module.hasSessionContent(1)).toBe(false);
    b.cast.handleSessionProject(reset());
    expect(b.module.hasSessionContent(1)).toBe(true);
    await rename(a, two, 'After');
    b.deliver();
    expect(a.playlists()).toEqual(['Before', 'After']);
    expect(b.state().snapshot).toEqual(a.state().snapshot);
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['Before', 'Two']);
  });
});

describe('edits held back while the project changes', () => {
  const DROPPED = 'The project changed, so the last edit was not saved.';
  const tick = () => new Promise((resolve) => setTimeout(resolve));

  /** Keeps the queue busy, so everything asked for next has to wait. */
  function hold(at: Machine) {
    let release!: () => void;
    const held = at.cast.mutatePatch(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { version: 0, upserts: {}, deletes: {} };
    });
    void held.catch(() => undefined);
    return () => release();
  }
  const queueAll = (at: Machine, sent: () => never) => Promise.allSettled([
    at.cast.mutate(sent), at.cast.mutatePatch(sent), at.cast.mutateWithResult(sent, null),
  ]);
  const refusals = (results: PromiseSettledResult<unknown>[]) => results.map((result) => (
    result.status === 'rejected' ? (result.reason as Error).message : 'accepted'
  ));

  it('refuses what was queued before joining', async () => {
    const a = await machine();
    a.cast.handleSessionState(SESSION_OFF);
    await tick();
    const sent = vi.fn();
    const release = hold(a);
    const queued = queueAll(a, sent as never);
    await tick();
    a.cast.handleSessionState(joining);
    a.cast.handleSessionProject(reset());
    a.cast.handleSessionState(active('a'));
    release();
    expect(refusals(await queued)).toEqual([DROPPED, DROPPED, DROPPED]);
    expect(sent).not.toHaveBeenCalled();
    expect(a.said).toEqual([DROPPED]);
    await rename(a, one, 'In the session');
    expect(saved()).toEqual(['In the session', 'Two']);
  });

  it('refuses what was queued before leaving, or before this machine\'s own project was back', async () => {
    const a = await machine('a');
    const sent = vi.fn();
    const release = hold(a);
    const before = queueAll(a, sent as never);
    await tick();
    ownLibrary = { ...repo.getSnapshot(), playlists: [] };
    a.cast.handleSessionState(SESSION_OFF);
    const between = queueAll(a, sent as never);
    // Waiting for the own project saves nothing, so it is neither refused nor reported.
    const waited = a.cast.mutateWithResult(async (shown) => ({ result: shown.playlists.length }), null, null);
    release();
    expect(refusals([...await before, ...await between])).toEqual(Array(6).fill(DROPPED));
    await expect(waited).resolves.toBe(0);
    expect(sent).not.toHaveBeenCalled();
    expect(a.said).toEqual([DROPPED]);
    await expect(a.cast.mutatePatch(async () => ({ version: 0, upserts: {}, deletes: {} }))).resolves.toBeTruthy();
  });

  it.each(['client', 'new host'])('still sends what was queued before a takeover or a new copy of the same project, %s', async (role) => {
    const a = await machine('a');
    const { project } = a.state();
    const release = hold(a);
    const queued = a.cast.mutatePatch(async () => commit(repo.renamePlaylist(one, 'Kept')));
    await tick();
    epoch = 2;
    a.cast.handleSessionState(active('a', role === 'client' ? 'b' : 'a'));
    if (role === 'client') {
      a.cast.handleSessionProject(reset());
      a.cast.handleSessionProject(reset());
    }
    release();
    await tick();
    a.deliver();
    await queued;
    expect(a.playlists()).toEqual(['Kept', 'Two']);
    expect(a.said).toEqual([]);
    expect(a.state().project).toBe(project);
  });

  it('keeps its own project when it starts and ends hosting, or never gets the copy it asked for', async () => {
    vi.resetModules();
    const { useAppStore } = await import('../../../apps/cast/renderer/contexts/app-store');
    const own = useAppStore.getState();
    await own.retrySnapshotLoad();
    own.handleSessionState(SESSION_OFF);
    own.handleSessionState(joining);
    own.handleSessionState(SESSION_OFF);
    own.handleSessionProject(reset());
    own.handleSessionState(active('host'));
    own.handleSessionState(SESSION_OFF);
    await tick();
    expect(useAppStore.getState().project).toBe(own.project);
  });

  it.each([
    ['its own project when its window reloaded', 1, true],
    ['a copy when its window reloaded after it took over', 2, false],
  ])('ends hosting with %s', async (_name, reloadedAt, kept) => {
    vi.resetModules();
    const { useAppStore } = await import('../../../apps/cast/renderer/contexts/app-store');
    epoch = reloadedAt;
    useAppStore.getState().handleSessionState(active('host'));
    await useAppStore.getState().retrySnapshotLoad();
    const { project } = useAppStore.getState();
    useAppStore.getState().handleSessionState(SESSION_OFF);
    await tick();
    expect(useAppStore.getState().project === project).toBe(kept);
  });

  it('does not undo the next project\'s last edit for a step asked for in this one', async () => {
    const a = await machine();
    const release = hold(a);
    const undo = a.cast.undo();
    await tick();
    a.cast.handleSessionState(joining);
    a.cast.handleSessionProject(reset());
    a.cast.handleSessionState(active('a'));
    release();
    await undo;
    expect(a.said).toEqual([]);
    expect(saved()).toEqual(['One', 'Two']);
  });
});

describe('refused by main', () => {
  const overIpc = (message: string) => new Error(`Error invoking remote method 'cast:write': Error: ${message}`);
  const LIVE = 'This slide is live. Only the Show operator can remove it.';
  const passing = [
    LIVE,
    'Reconnecting to the host.',
    'The host was lost before this change was saved.',
    'The connection to the host was lost. This change was not saved.',
  ];

  it('is told in the words main uses', async () => {
    const live = { slide: { itemRef: { type: 'presentation', id: 'deck' }, slideId: 'slide' }, overlays: [], audio: {}, video: {} };
    await expect(assertLiveEditAllowed(live as unknown as SessionLiveState, 'deleteSlide', ['slide'], repo as never)).rejects.toThrow(LIVE);
  });

  it.each(['mutate', 'mutatePatch'] as const)('says why once and leaves the status bar alone, %s', async (write) => {
    const a = await machine('a');
    const before = a.state().statusText;
    await expect(a.cast[write](async () => { throw overIpc(LIVE); })).rejects.toThrow(LIVE);
    expect(a.said).toEqual([LIVE]);
    expect(a.state().statusText).toBe(before);
  });

  it('leaves it to a caller that shows the reason itself', async () => {
    const a = await machine('a');
    await expect(a.cast.mutatePatch(async () => { throw overIpc(LIVE); }, { callerShowsFailure: true })).rejects.toThrow(LIVE);
    expect(a.said).toEqual([]);
  });

  it('keeps the usual wording outside a session and for the database\'s own words', async () => {
    const a = await machine('a');
    await expect(a.cast.mutatePatch(async () => { throw overIpc('FOREIGN KEY constraint failed'); })).rejects.toThrow();
    expect(a.state().statusText).toBe('Operation failed');
    a.cast.handleSessionState(SESSION_OFF);
    await new Promise((resolve) => setTimeout(resolve));
    a.cast.setStatusText('Ready');
    await expect(a.cast.mutatePatch(async () => { throw overIpc('disk is full'); })).rejects.toThrow();
    expect(a.state().statusText).toBe('Operation failed');
    expect(a.said).toEqual([]);
  });

  it.each(passing)('keeps an undo that was refused for now: %s', async (reason) => {
    const a = await machine('a');
    await rename(a, one, 'First');
    await rename(a, one, 'Second');
    vi.spyOn(window.castApi, 'applySnapshotPatch').mockRejectedValueOnce(overIpc(reason));
    await a.run(a.cast.undo);
    expect(a.said).toEqual([reason]);
    expect(a.state()).toMatchObject({ canUndo: true, canRedo: false });
    expect(a.playlists()).toEqual(['Second', 'Two']);
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['First', 'Two']);
    vi.spyOn(window.castApi, 'applySnapshotPatch').mockRejectedValueOnce(overIpc(reason));
    await a.run(a.cast.redo);
    expect(a.state().canRedo).toBe(true);
    await a.run(a.cast.redo);
    expect(saved()).toEqual(['Second', 'Two']);
  });

  it('does not undo twice when the host had saved the undo before it was lost', async () => {
    const a = await machine('a');
    await rename(a, one, 'Edited');
    vi.spyOn(window.castApi, 'applySnapshotPatch').mockImplementationOnce(async (patch) => {
      commit(repo.applyPatch(patch));
      throw overIpc('The host was lost before this change was saved.');
    });
    await a.run(a.cast.undo);
    expect(a.playlists()).toEqual(['One', 'Two']);
    const changes = log.length;
    await a.run(a.cast.undo);
    expect(log).toHaveLength(changes);
    expect(a.state()).toMatchObject({ canUndo: false, statusText: 'Undo skipped, the project has changed since' });
  });

  it('does not bring an undo into a history that has started over', async () => {
    const a = await machine('a');
    await rename(a, one, 'Edited');
    vi.spyOn(window.castApi, 'applySnapshotPatch').mockImplementationOnce(async () => {
      a.cast.handleSessionProject(reset());
      throw overIpc('The host was lost before this change was saved.');
    });
    await a.run(a.cast.undo);
    expect(a.state().canUndo).toBe(false);
  });

  it('drops an undo that is refused every time, and says why', async () => {
    const a = await machine('a');
    await rename(a, one, 'First');
    await rename(a, one, 'Second');
    vi.spyOn(window.castApi, 'applySnapshotPatch').mockRejectedValueOnce(overIpc('Leave the session before restoring a project.'));
    await a.run(a.cast.undo);
    expect(a.said).toEqual(['Leave the session before restoring a project.']);
    await a.run(a.cast.undo);
    expect(saved()).toEqual(['One', 'Two']);
  });
});
