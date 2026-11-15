import { describe, expect, it } from 'vitest';
import type {
  InstallRequest,
  PlatformAdapterDeps,
  ReplaceJournal,
  ReplaceJournalEntry,
} from '../../../../../apps/cloud/main/platform/adapter';
import { createDarwinPlatformAdapter } from '../../../../../apps/cloud/main/platform/darwin';
import { CAST_APP, FLUX_APP, createFakeFs, createScriptedExec, darwinEnv, OK } from './fixtures';

const plist = (bundleId: string) =>
  `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>${bundleId}</string>` +
  `<key>CFBundleShortVersionString</key><string>1.0.0</string></dict></plist>`;
const DIR = '/Users/test/Applications';
const TARGET = `${DIR}/LumaCast.app`;
const BACKUP = `${DIR}/.LumaCast.app.backup-abcd1234`;
const FLUX_BACKUP = `${DIR}/.${FLUX_APP.mac.bundleName}.backup-abcd1234`;
const PLIST = (bundle: string) => `${bundle}/Contents/Info.plist`;

function fakeJournal(initial: ReplaceJournalEntry[] = []) {
  const entries = new Map(initial.map((entry) => [entry.id, entry]));
  const log: string[] = [];
  const journal: ReplaceJournal = {
    begin: async (entry) => {
      log.push(`begin ${entry.targetPath} ${entry.backupPath.slice(0, DIR.length + 20)}`);
      entries.set(entry.id, entry);
    },
    end: async (id) => {
      log.push('end');
      entries.delete(id);
    },
    pending: () => [...entries.values()],
  };
  return { journal, entries, log };
}

function rig(options: { files?: Record<string, string>; dirs?: string[]; writable?: string[]; journal?: ReplaceJournal }) {
  const fakeFs = createFakeFs({ files: options.files, dirs: options.dirs, writableDirs: options.writable ?? [DIR] });
  const scripted = createScriptedExec((call) => {
    if (call.file === 'ditto' && call.args[0] === '-x') {
      const staged = `${call.args[3]}/LumaCast.app`;
      fakeFs.state.files.set(PLIST(staged), plist('com.lumacast.app'));
      fakeFs.state.dirs.add(staged);
    }
    return OK;
  });
  const deps: PlatformAdapterDeps = { env: darwinEnv(), fs: fakeFs.fs, exec: scripted.exec, journal: options.journal };
  return { adapter: createDarwinPlatformAdapter(deps), fs: fakeFs.state };
}

const entry = (overrides: Partial<ReplaceJournalEntry> = {}): ReplaceJournalEntry => ({
  id: 'op-1',
  app: 'cast',
  targetPath: TARGET,
  backupPath: BACKUP,
  startedAt: '2026-11-12T00:00:00.000Z',
  ...overrides,
});

describe('darwin replace journal', () => {
  const request: InstallRequest = {
    app: CAST_APP,
    artifact: { kind: 'mac-zip', name: 'LumaCast-2.0.0-arm64-mac.zip', url: 'https://x', sha512: 'x', size: 1 },
    artifactPath: '/dl/LumaCast-2.0.0-arm64-mac.zip',
    scope: 'user',
  };

  it('journals the replacement before the old bundle moves aside and clears it after the commit', async () => {
    const j = fakeJournal();
    const r = rig({ files: { [PLIST(TARGET)]: plist('com.lumacast.app') }, dirs: [TARGET], journal: j.journal });
    await r.adapter.install(request);
    expect(j.log[0]).toMatch(/^begin \/Users\/test\/Applications\/LumaCast\.app/);
    expect(r.fs.renamed[0]).toMatchObject({ from: TARGET });
    expect(j.log.at(-1)).toBe('end');
    expect(j.entries.size).toBe(0);
  });

  it('does not journal a fresh install (nothing is moved aside)', async () => {
    const j = fakeJournal();
    const r = rig({ journal: j.journal });
    await r.adapter.install(request);
    expect(j.log).toEqual([]);
  });
});

describe('darwin recover', () => {
  it('puts the previous app back when the crash left no app at the target', async () => {
    const j = fakeJournal([entry()]);
    const r = rig({ files: { [PLIST(BACKUP)]: plist('com.lumacast.app') }, dirs: [BACKUP], journal: j.journal });
    const actions = await r.adapter.recover!();
    expect(actions).toEqual([{ app: 'cast', path: TARGET, outcome: 'restored' }]);
    expect(r.fs.files.has(PLIST(TARGET))).toBe(true);
    expect(r.fs.files.has(PLIST(BACKUP))).toBe(false);
    expect(j.entries.size).toBe(0);
  });

  it.each([false, true])('preserves a wrong-ID backup when the target exists (%s)', async (hasTarget) => {
    const j = fakeJournal([entry()]);
    const files = { [PLIST(BACKUP)]: plist(FLUX_APP.bundleId) };
    const dirs = [BACKUP];
    if (hasTarget) {
      files[PLIST(TARGET)] = plist(CAST_APP.bundleId);
      dirs.push(TARGET);
    }
    const r = rig({ files, dirs, journal: j.journal });
    const actions = await r.adapter.recover!();
    expect(actions).toEqual([
      expect.objectContaining({ app: 'cast', path: BACKUP, outcome: 'needs-attention' }),
    ]);
    expect(r.fs.files.has(PLIST(TARGET))).toBe(hasTarget);
    expect(r.fs.files.has(PLIST(BACKUP))).toBe(true);
    expect(r.fs.renamed).toEqual([]);
    expect(r.fs.removed).toEqual([]);
    expect(j.entries.size).toBe(1);
  });

  it('recovers the correct app when an unrelated journal references its backup', async () => {
    const j = fakeJournal([entry({ backupPath: FLUX_BACKUP })]);
    const r = rig({
      files: {
        [PLIST(FLUX_BACKUP)]: plist(FLUX_APP.bundleId),
        [PLIST(TARGET)]: plist(CAST_APP.bundleId),
      },
      dirs: [FLUX_BACKUP, TARGET],
      journal: j.journal,
    });
    const actions = await r.adapter.recover!();
    const fluxTarget = `${DIR}/${FLUX_APP.mac.bundleName}`;
    expect(actions).toEqual([
      expect.objectContaining({ app: 'cast', path: FLUX_BACKUP, outcome: 'needs-attention' }),
      { app: 'flux', path: fluxTarget, outcome: 'restored' },
    ]);
    expect(r.fs.files.get(PLIST(fluxTarget))).toBe(plist(FLUX_APP.bundleId));
    expect(r.fs.files.get(PLIST(TARGET))).toBe(plist(CAST_APP.bundleId));
    expect(r.fs.removed).toEqual([]);
    expect(j.entries.size).toBe(1);
  });

  it('completes the replace when the new app was already in place: drops the backup', async () => {
    const j = fakeJournal([entry()]);
    const r = rig({
      files: { [PLIST(BACKUP)]: plist('com.lumacast.app'), [PLIST(TARGET)]: plist('com.lumacast.app') },
      dirs: [BACKUP, TARGET],
      journal: j.journal,
    });
    const actions = await r.adapter.recover!();
    expect(actions).toEqual([{ app: 'cast', path: TARGET, outcome: 'completed' }]);
    expect(r.fs.removed).toContain(BACKUP);
    expect(r.fs.files.has(PLIST(TARGET))).toBe(true);
  });

  it('sweeps an orphan backup the journal never recorded', async () => {
    const r = rig({ files: { [PLIST(BACKUP)]: plist('com.lumacast.app') }, dirs: [BACKUP] });
    const actions = await r.adapter.recover!();
    expect(actions).toEqual([{ app: 'cast', path: TARGET, outcome: 'restored' }]);
  });

  it('removes a half-copied incoming directory', async () => {
    const incoming = `${DIR}/.LumaCast.app.incoming-abcd1234`;
    const r = rig({ files: { [PLIST(incoming)]: 'partial' }, dirs: [incoming] });
    const actions = await r.adapter.recover!();
    expect(actions).toEqual([{ app: 'cast', path: incoming, outcome: 'removed-orphan' }]);
    expect(r.fs.removed).toContain(incoming);
  });

  it('leaves a backup alone when the target is some other app, and says so', async () => {
    const r = rig({
      files: { [PLIST(BACKUP)]: plist('com.lumacast.app'), [PLIST(TARGET)]: plist('com.example.other') },
      dirs: [BACKUP, TARGET],
    });
    const actions = await r.adapter.recover!();
    expect(actions[0]).toMatchObject({ outcome: 'needs-attention' });
    expect(r.fs.removed).toEqual([]);
    expect(r.fs.renamed).toEqual([]);
  });

  it('ignores a journal entry that points outside the install roots (the journal is user-writable)', async () => {
    const j = fakeJournal([entry({ targetPath: '/etc/LumaCast.app', backupPath: '/etc/.LumaCast.app.backup-abcd1234' })]);
    const r = rig({ files: { '/etc/.LumaCast.app.backup-abcd1234/x': 'y' }, dirs: ['/etc/.LumaCast.app.backup-abcd1234'], journal: j.journal });
    const actions = await r.adapter.recover!();
    expect(actions[0]).toMatchObject({ outcome: 'needs-attention' });
    expect(r.fs.removed).toEqual([]);
    expect(r.fs.renamed).toEqual([]);
    // Left journaled: it is surfaced again rather than silently dropped.
    expect(j.entries.size).toBe(1);
  });

  it('reports a backup in a folder that needs administrator rights instead of touching it', async () => {
    const systemBackup = '/Applications/.LumaCast.app.backup-abcd1234';
    const r = rig({ files: { [PLIST(systemBackup)]: plist('com.lumacast.app') }, dirs: [systemBackup], writable: [] });
    const actions = await r.adapter.recover!();
    expect(actions).toEqual([expect.objectContaining({ app: 'cast', outcome: 'needs-attention' })]);
    expect(r.fs.renamed).toEqual([]);
  });

  it('does nothing when there is nothing to recover', async () => {
    const r = rig({ files: { [PLIST(TARGET)]: plist('com.lumacast.app') }, dirs: [TARGET] });
    await expect(r.adapter.recover!()).resolves.toEqual([]);
  });
});
