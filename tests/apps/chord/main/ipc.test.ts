import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// ipc.ts imports `ipcMain` from 'electron' at module scope for `registerIpc`
// (not exercised here); `createIpcHandlers` never calls it, but the import
// still has to resolve to *something* under plain Node/vitest.
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

import {
  DocumentDirtyTracker,
  admitProjectMedia,
  createIpcHandlers,
  MAX_CUE_FILE_BYTES,
  ProjectPathGrants,
  type IpcDeps,
} from '../../../../apps/chord/main/ipc';
import { IPC_CHANNELS } from '../../../../apps/chord/main/ipc-channels';
import { MediaAdmissionError, buildMediaUrl } from '../../../../apps/chord/main/media-scheme';
import { createEmptyProject } from '../../../../apps/chord/shared/project-schema';
import type {
  ChordBackground,
  ChordProject,
  ChordMediaRef,
  RecentProject,
} from '../../../../apps/chord/shared/project';
import type { ExportSink, ImportedFile, ImportKind } from '../../../../apps/chord/shared/desktop-api';
import type { PortableCopyReporter } from '../../../../apps/chord/main/portable-project-copy';

function fakeAdmittedFile(filePath: string, kind: ImportKind): ImportedFile {
  return {
    kind,
    path: filePath,
    name: filePath.split('/').pop() ?? filePath,
    url: kind === 'cues' ? null : buildMediaUrl(filePath),
    sizeBytes: 10,
  };
}

type DepsOverrides = { [K in keyof IpcDeps]?: Partial<IpcDeps[K]> };

function offeredPaths(...paths: string[]): ProjectPathGrants {
  const grants = new ProjectPathGrants();
  for (const path of paths) grants.grant(path);
  return grants;
}

function makeDeps(overrides: DepsOverrides = {}): IpcDeps {
  return {
    dialogs: {
      showOpenProjectDialog: vi.fn(async () => null),
      showSaveProjectDialog: vi.fn(async () => null),
      showPortableCopyParentDialog: vi.fn(async () => null),
      showOpenMediaDialog: vi.fn(async () => null),
      showSaveCueDialog: vi.fn(async () => null),
      showSaveExportDialog: vi.fn(async () => null),
      ...overrides.dialogs,
    },
    windowControl: {
      documentNavigationReady: vi.fn(async () => {}),
      requestWindowClose: vi.fn(async () => false),
      setTitle: vi.fn(),
      setDocumentEdited: vi.fn(),
      showApplicationMenu: vi.fn(),
      setEditableFocus: vi.fn(),
      ...overrides.windowControl,
    },
    shellEffects: {
      showItemInFolder: vi.fn(),
      ...overrides.shellEffects,
    },
    projectStore: {
      read: vi.fn(async (p: string) => ({ project: createEmptyProject('2026-01-01T00:00:00.000Z', 'id-1'), path: p })),
      write: vi.fn(async () => {}),
      ...overrides.projectStore,
    },
    recovery: {
      write: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
      list: vi.fn(async () => []),
      read: vi.fn(async () => null),
      ...overrides.recovery,
    },
    // '/tmp/song.lumachord' stands in for a path the OS asked main to open.
    openGrants: overrides.openGrants as ProjectPathGrants ?? offeredPaths('/tmp/song.lumachord'),
    recentProjects: {
      list: vi.fn(async () => []),
      push: vi.fn(async (entry: RecentProject) => [entry]),
      ...overrides.recentProjects,
    },
    admissions: {
      admit: vi.fn(async (p: string, kind: ImportKind) => fakeAdmittedFile(p, kind)),
      isAdmitted: vi.fn(() => false),
      ...overrides.admissions,
    },
    portableCopyJobs: {
      run: <T>(_jobId: string, work: (signal: AbortSignal, report: PortableCopyReporter) => Promise<T>) =>
        work(new AbortController().signal, () => {}),
      cancel: vi.fn(),
      ...overrides.portableCopyJobs,
    },
    exportSinks: {
      open: vi.fn(async (p: string): Promise<ExportSink> => ({ id: 'sink-1', path: p })),
      write: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
      ...overrides.exportSinks,
    },
    clock: {
      now: vi.fn(() => '2026-01-01T00:00:00.000Z'),
      createId: vi.fn(() => 'new-id'),
      ...overrides.clock,
    },
    dirty: { set: vi.fn(), ...overrides.dirty },
    textFiles: {
      readTextFileWithLimit: vi.fn(async () => 'file text'),
      writeTextFile: vi.fn(async () => {}),
      ...overrides.textFiles,
    },
  };
}

function project(overrides: Partial<ChordProject> = {}): ChordProject {
  return { ...createEmptyProject('2026-01-01T00:00:00.000Z', 'id-1'), ...overrides };
}

describe('apps/chord createIpcHandlers: newProject / openProject', () => {
  it('newProject builds an empty project with a fresh id and timestamp', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    const document = await handlers[IPC_CHANNELS.newProject]();

    expect(document).toEqual({ project: createEmptyProject('2026-01-01T00:00:00.000Z', 'new-id'), path: null });
  });

  it('openProject uses the given path without showing a dialog', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    const document = await handlers[IPC_CHANNELS.openProject]('/tmp/song.lumachord');

    expect(deps.dialogs.showOpenProjectDialog).not.toHaveBeenCalled();
    expect(deps.projectStore.read).toHaveBeenCalledWith('/tmp/song.lumachord');
    expect(document).not.toBeNull();
    expect(deps.recentProjects.push).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/tmp/song.lumachord' }),
    );
  });

  it('openProject shows a dialog when no path is given, and returns null when cancelled', async () => {
    const deps = makeDeps({ dialogs: { showOpenProjectDialog: vi.fn(async () => null) } });
    const handlers = createIpcHandlers(deps);

    const document = await handlers[IPC_CHANNELS.openProject]();

    expect(deps.dialogs.showOpenProjectDialog).toHaveBeenCalledOnce();
    expect(document).toBeNull();
    expect(deps.projectStore.read).not.toHaveBeenCalled();
  });

  it('openProject admits the project media it opened', async () => {
    const withMedia = project({
      audio: { path: '/music/song.mp3', name: 'song.mp3', durationMs: 1000 },
      background: {
        kind: 'image',
        media: { path: '/img/bg.png', name: 'bg.png', durationMs: null },
        fit: 'cover',
        dim: 0,
        blur: 0,
        loop: false,
      },
    });
    const deps = makeDeps({
      projectStore: { read: vi.fn(async (p: string) => ({ project: withMedia, path: p })) },
    });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.openProject]('/tmp/song.lumachord');

    expect(deps.admissions.admit).toHaveBeenCalledWith('/music/song.mp3', 'audio');
    expect(deps.admissions.admit).toHaveBeenCalledWith('/img/bg.png', 'image');
  });

  it('rejects a non-string path', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.openProject](42)).rejects.toThrow();
  });

  it('refuses a renderer-supplied path that main never offered, without reading it', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.openProject]('/Users/x/secret.lumachord')).rejects.toThrow(/not chosen in a dialog/);

    expect(deps.projectStore.read).not.toHaveBeenCalled();
    expect(deps.recentProjects.push).not.toHaveBeenCalled();
    // ...and it earned no write authority either.
    await expect(
      handlers[IPC_CHANNELS.saveProject]({ project: project(), path: '/Users/x/secret.lumachord' }),
    ).rejects.toThrow(/not opened or chosen/);
  });

  it('opens a path main listed as recent', async () => {
    const recent = [{ path: '/Users/x/recent.lumachord', title: 'Recent', openedAt: '2026-01-01T00:00:00.000Z' }];
    const deps = makeDeps({ recentProjects: { list: vi.fn(async () => recent) } });
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.openProject]('/Users/x/recent.lumachord')).rejects.toThrow();
    await handlers[IPC_CHANNELS.recentProjects]();
    await expect(handlers[IPC_CHANNELS.openProject]('/Users/x/recent.lumachord')).resolves.not.toBeNull();
  });

  it('reopens a path already opened or chosen this session', async () => {
    const deps = makeDeps({ dialogs: { showOpenProjectDialog: vi.fn(async () => '/Users/x/picked.lumachord') } });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.openProject]();
    await expect(handlers[IPC_CHANNELS.openProject]('/Users/x/picked.lumachord')).resolves.not.toBeNull();
  });
});

describe('apps/chord createIpcHandlers: saveProject', () => {
  it('writes directly when the document already has a path', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    const doc = { project: project(), path: '/tmp/song.lumachord' };
    await handlers[IPC_CHANNELS.openProject]('/tmp/song.lumachord');

    const result = await handlers[IPC_CHANNELS.saveProject](doc);

    expect(deps.dialogs.showSaveProjectDialog).not.toHaveBeenCalled();
    expect(deps.projectStore.write).toHaveBeenCalledWith('/tmp/song.lumachord', expect.any(Object));
    expect(result).toBe('/tmp/song.lumachord');
    expect(deps.recentProjects.push).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/tmp/song.lumachord' }),
    );
  });

  it('refuses to save to a renderer-supplied path that was never opened or chosen', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(
      handlers[IPC_CHANNELS.saveProject]({ project: project(), path: '/Users/x/.ssh/authorized_keys' }),
    ).rejects.toThrow(/not opened or chosen/);
    expect(deps.projectStore.write).not.toHaveBeenCalled();
  });

  it('allows later saves to a path chosen in the save dialog', async () => {
    const deps = makeDeps({ dialogs: { showSaveProjectDialog: vi.fn(async () => '/tmp/chosen.lumachord') } });
    const handlers = createIpcHandlers(deps);
    await handlers[IPC_CHANNELS.saveProject]({ project: project(), path: null });
    await expect(handlers[IPC_CHANNELS.saveProject]({ project: project(), path: '/tmp/chosen.lumachord' }))
      .resolves.toBe('/tmp/chosen.lumachord');
    expect(deps.dialogs.showSaveProjectDialog).toHaveBeenCalledOnce();
  });

  it('shows a save dialog when the document has no path', async () => {
    const deps = makeDeps({
      dialogs: { showSaveProjectDialog: vi.fn(async () => '/tmp/chosen.lumachord') },
    });
    const handlers = createIpcHandlers(deps);
    const doc = { project: project(), path: null };

    const result = await handlers[IPC_CHANNELS.saveProject](doc);

    expect(deps.dialogs.showSaveProjectDialog).toHaveBeenCalledOnce();
    expect(deps.projectStore.write).toHaveBeenCalledWith('/tmp/chosen.lumachord', expect.any(Object));
    expect(result).toBe('/tmp/chosen.lumachord');
  });

  it('forces the save dialog when saveAs is set, even with an existing path', async () => {
    const deps = makeDeps({
      dialogs: { showSaveProjectDialog: vi.fn(async () => '/tmp/renamed.lumachord') },
    });
    const handlers = createIpcHandlers(deps);
    const doc = { project: project(), path: '/tmp/song.lumachord' };

    const result = await handlers[IPC_CHANNELS.saveProject](doc, { saveAs: true });

    expect(deps.dialogs.showSaveProjectDialog).toHaveBeenCalledOnce();
    expect(result).toBe('/tmp/renamed.lumachord');
  });

  it('returns null and does not write when the save dialog is cancelled', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    const doc = { project: project(), path: null };

    const result = await handlers[IPC_CHANNELS.saveProject](doc);

    expect(result).toBeNull();
    expect(deps.projectStore.write).not.toHaveBeenCalled();
  });

  it('rejects a document whose project does not match the project schema', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    await expect(
      handlers[IPC_CHANNELS.saveProject]({ project: { not: 'a project' }, path: '/tmp/x.lumachord' }),
    ).rejects.toThrow();
    expect(deps.projectStore.write).not.toHaveBeenCalled();
  });

  it('rejects a malformed envelope (missing path field)', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.saveProject]({ project: project() })).rejects.toThrow();
  });
});

describe('apps/chord createIpcHandlers: recentProjects / setDocumentState', () => {
  it('recentProjects delegates to the store', async () => {
    const list = [{ path: '/a', title: 'A', openedAt: '2026-01-01T00:00:00.000Z' }];
    const deps = makeDeps({ recentProjects: { list: vi.fn(async () => list) } });
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.recentProjects]()).resolves.toEqual(list);
  });

  it('setDocumentState sets a plain title with no bullet when clean', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.setDocumentState]({ title: 'My Song', path: '/tmp/x.lumachord', dirty: false });

    expect(deps.windowControl.setTitle).toHaveBeenCalledWith('My Song — LumaChord');
    expect(deps.windowControl.setDocumentEdited).toHaveBeenCalledWith(false);
    expect(deps.dirty.set).toHaveBeenCalledWith(false);
  });

  it('setDocumentState prefixes a bullet when dirty', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.setDocumentState]({ title: 'My Song', path: null, dirty: true });

    expect(deps.windowControl.setTitle).toHaveBeenCalledWith('• My Song — LumaChord');
    expect(deps.windowControl.setDocumentEdited).toHaveBeenCalledWith(true);
    expect(deps.dirty.set).toHaveBeenCalledWith(true);
  });

  it('rejects a malformed document-state payload', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.setDocumentState]({ title: 'x' })).rejects.toThrow();
  });
});

describe('apps/chord createIpcHandlers: media', () => {
  it('importMedia opens a kind-filtered dialog then admits the chosen path', async () => {
    const deps = makeDeps({ dialogs: { showOpenMediaDialog: vi.fn(async () => '/music/song.mp3') } });
    const handlers = createIpcHandlers(deps);

    const result = await handlers[IPC_CHANNELS.importMedia]('audio');

    expect(deps.dialogs.showOpenMediaDialog).toHaveBeenCalledWith('audio');
    expect(deps.admissions.admit).toHaveBeenCalledWith('/music/song.mp3', 'audio');
    expect(result).toEqual(fakeAdmittedFile('/music/song.mp3', 'audio'));
  });

  it('importMedia returns null when the dialog is cancelled', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.importMedia]('image')).resolves.toBeNull();
    expect(deps.admissions.admit).not.toHaveBeenCalled();
  });

  it('importMedia rejects an unknown kind', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.importMedia]('not-a-kind')).rejects.toThrow();
  });

  it('admitFiles skips unsupported extensions and admits the rest', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    const result = await handlers[IPC_CHANNELS.admitFiles]([
      '/music/song.mp3',
      '/random/file.exe',
      '/images/bg.png',
    ]);

    expect(deps.admissions.admit).toHaveBeenCalledWith('/music/song.mp3', 'audio');
    expect(deps.admissions.admit).toHaveBeenCalledWith('/images/bg.png', 'image');
    expect(deps.admissions.admit).not.toHaveBeenCalledWith('/random/file.exe', expect.anything());
    expect(result).toEqual([
      fakeAdmittedFile('/music/song.mp3', 'audio'),
      fakeAdmittedFile('/images/bg.png', 'image'),
    ]);
  });

  it('admitFiles skips a file whose admission throws (missing/oversized) rather than failing the batch', async () => {
    const deps = makeDeps({
      admissions: {
        admit: vi.fn(async (p: string, kind: ImportKind) => {
          if (p === '/music/bad.mp3') throw new Error('File does not exist');
          return fakeAdmittedFile(p, kind);
        }),
        isAdmitted: vi.fn(() => false),
      },
    });
    const handlers = createIpcHandlers(deps);

    const result = await handlers[IPC_CHANNELS.admitFiles](['/music/bad.mp3', '/music/good.mp3']);

    expect(result).toEqual([fakeAdmittedFile('/music/good.mp3', 'audio')]);
  });

  it('mediaUrl returns a scheme URL only for an admitted path', async () => {
    const deps = makeDeps({ admissions: { isAdmitted: vi.fn((p: string) => p === '/music/song.mp3') } });
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.mediaUrl]('/music/song.mp3')).resolves.toBe(buildMediaUrl('/music/song.mp3'));
    await expect(handlers[IPC_CHANNELS.mediaUrl]('/music/other.mp3')).resolves.toBeNull();
  });

  it('readCueFile refuses an unadmitted path without touching the filesystem', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.readCueFile]('/lyrics.lrc')).rejects.toThrow(/unadmitted/);
    expect(deps.textFiles.readTextFileWithLimit).not.toHaveBeenCalled();
  });

  it('readCueFile reads an admitted path under the 10 MB limit', async () => {
    const deps = makeDeps({ admissions: { isAdmitted: vi.fn(() => true) } });
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.readCueFile]('/lyrics.lrc')).resolves.toBe('file text');
    expect(deps.textFiles.readTextFileWithLimit).toHaveBeenCalledWith('/lyrics.lrc', MAX_CUE_FILE_BYTES);
  });
});

describe('apps/chord createIpcHandlers: cue export / general export / reveal', () => {
  it('exportCues shows a format-specific save dialog and writes the text', async () => {
    const deps = makeDeps({ dialogs: { showSaveCueDialog: vi.fn(async () => '/tmp/lyrics.srt') } });
    const handlers = createIpcHandlers(deps);

    const result = await handlers[IPC_CHANNELS.exportCues]('1\n00:00:01,000 --> 00:00:02,000\nHi\n', 'srt', 'lyrics');

    expect(deps.dialogs.showSaveCueDialog).toHaveBeenCalledWith('lyrics', 'srt');
    expect(deps.textFiles.writeTextFile).toHaveBeenCalledWith('/tmp/lyrics.srt', expect.stringContaining('Hi'));
    expect(result).toBe('/tmp/lyrics.srt');
  });

  it('exportCues returns null and writes nothing when cancelled', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.exportCues]('text', 'csv', 'lyrics')).resolves.toBeNull();
    expect(deps.textFiles.writeTextFile).not.toHaveBeenCalled();
  });

  it('exportCues rejects an unknown format', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.exportCues]('text', 'xml', 'lyrics')).rejects.toThrow();
  });

  it('chooseExportPath delegates to the save dialog', async () => {
    const deps = makeDeps({ dialogs: { showSaveExportDialog: vi.fn(async () => '/tmp/out.mp4') } });
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.chooseExportPath]('out', 'mp4')).resolves.toBe('/tmp/out.mp4');
    expect(deps.dialogs.showSaveExportDialog).toHaveBeenCalledWith('out', 'mp4');
  });

  it('exportOpen refuses a path that was not chosen in the export dialog', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.exportOpen]('/tmp/evil.mp4')).rejects.toThrow(/not chosen in a dialog/);
    expect(deps.exportSinks.open).not.toHaveBeenCalled();
  });

  it('exportOpen/Write/Close/Abort delegate to the sink registry', async () => {
    const deps = makeDeps({ dialogs: { showSaveExportDialog: vi.fn(async () => '/tmp/out.mp4') } });
    const handlers = createIpcHandlers(deps);
    await handlers[IPC_CHANNELS.chooseExportPath]('out', 'mp4');

    const sink = await handlers[IPC_CHANNELS.exportOpen]('/tmp/out.mp4');
    expect(sink).toEqual({ id: 'sink-1', path: '/tmp/out.mp4' });

    const bytes = new Uint8Array([1, 2, 3]);
    await handlers[IPC_CHANNELS.exportWrite]('sink-1', 10, bytes);
    expect(deps.exportSinks.write).toHaveBeenCalledWith('sink-1', 10, bytes);

    await handlers[IPC_CHANNELS.exportClose]('sink-1');
    expect(deps.exportSinks.close).toHaveBeenCalledWith('sink-1');

    await handlers[IPC_CHANNELS.exportAbort]('sink-1');
    expect(deps.exportSinks.abort).toHaveBeenCalledWith('sink-1');
  });

  it('exportWrite rejects a negative position or non-Uint8Array bytes', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.exportWrite]('sink-1', -1, new Uint8Array())).rejects.toThrow();
    await expect(handlers[IPC_CHANNELS.exportWrite]('sink-1', 0, [1, 2, 3])).rejects.toThrow();
    expect(deps.exportSinks.write).not.toHaveBeenCalled();
  });

  it('revealPath allows an admitted media path', async () => {
    const deps = makeDeps({ admissions: { isAdmitted: vi.fn(() => true) } });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.revealPath]('/music/song.mp3');
    expect(deps.shellEffects.showItemInFolder).toHaveBeenCalledWith('/music/song.mp3');
  });

  it('revealPath allows a path chosen via chooseExportPath', async () => {
    const deps = makeDeps({ dialogs: { showSaveExportDialog: vi.fn(async () => '/tmp/out.mp4') } });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.chooseExportPath]('out', 'mp4');
    await handlers[IPC_CHANNELS.revealPath]('/tmp/out.mp4');

    expect(deps.shellEffects.showItemInFolder).toHaveBeenCalledWith('/tmp/out.mp4');
  });

  it('revealPath allows the sink path returned by exportOpen', async () => {
    const deps = makeDeps({ dialogs: { showSaveExportDialog: vi.fn(async () => '/tmp/out.mp4') } });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.chooseExportPath]('out', 'mp4');
    await handlers[IPC_CHANNELS.exportOpen]('/tmp/out.mp4');
    await handlers[IPC_CHANNELS.revealPath]('/tmp/out.mp4');

    expect(deps.shellEffects.showItemInFolder).toHaveBeenCalledWith('/tmp/out.mp4');
  });

  it('revealPath refuses a path that was never admitted or exported', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);

    await expect(handlers[IPC_CHANNELS.revealPath]('/etc/passwd')).rejects.toThrow(/unrecognized/);
    expect(deps.shellEffects.showItemInFolder).not.toHaveBeenCalled();
  });
});

describe('apps/chord DocumentDirtyTracker', () => {
  it('delegates ready/close only through the window owner and validates consent', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await handlers[IPC_CHANNELS.documentNavigationReady]();
    expect(deps.windowControl.documentNavigationReady).toHaveBeenCalledOnce();
    await handlers[IPC_CHANNELS.requestWindowClose](false);
    expect(deps.windowControl.requestWindowClose).toHaveBeenCalledExactlyOnceWith(false);
    expect(() => handlers[IPC_CHANNELS.requestWindowClose]('true')).toThrow();
    expect(deps.windowControl.requestWindowClose).toHaveBeenCalledOnce();
  });
  it('starts clean and reflects set() calls', () => {
    const tracker = new DocumentDirtyTracker();
    expect(tracker.get()).toBe(false);
    tracker.set(true);
    expect(tracker.get()).toBe(true);
    tracker.set(false);
    expect(tracker.get()).toBe(false);
  });
});

describe('apps/chord admitProjectMedia', () => {
  function backgroundWith(kind: 'image' | 'video', media: ChordMediaRef): ChordBackground {
    return { kind, media, fit: 'cover', dim: 0, blur: 0, loop: false };
  }

  it('admits the audio path and an image/video background', async () => {
    const admit = vi.fn(async (p: string, kind: ImportKind) => fakeAdmittedFile(p, kind));
    const p = project({
      audio: { path: '/music/song.mp3', name: 'song.mp3', durationMs: 1000 },
      background: backgroundWith('video', { path: '/video/bg.mp4', name: 'bg.mp4', durationMs: 5000 }),
    });

    await admitProjectMedia({ admit, isAdmitted: vi.fn() }, p);

    expect(admit).toHaveBeenCalledWith('/music/song.mp3', 'audio');
    expect(admit).toHaveBeenCalledWith('/video/bg.mp4', 'video');
  });

  it('does nothing for a color background and a project with no audio', async () => {
    const admit = vi.fn(async (p: string, kind: ImportKind) => fakeAdmittedFile(p, kind));
    const p = project({ audio: null, background: { kind: 'color', color: '#000000' } });

    await admitProjectMedia({ admit, isAdmitted: vi.fn() }, p);

    expect(admit).not.toHaveBeenCalled();
  });

  it('does not fail the open on an admission failure; it reports why, per channel', async () => {
    const admit = vi.fn(async (p: string) => {
      if (p === '/gone.mp3') throw new MediaAdmissionError('not-found', 'File does not exist');
      if (p === '/huge.mp4') throw new MediaAdmissionError('too-large', 'too big');
      throw new Error('EACCES');
    });
    const p = project({
      audio: { path: '/gone.mp3', name: 'gone.mp3', durationMs: null },
      background: backgroundWith('video', { path: '/huge.mp4', name: 'huge.mp4', durationMs: 5000 }),
    });

    await expect(admitProjectMedia({ admit, isAdmitted: vi.fn() }, p)).resolves.toEqual([
      { channel: 'audio', path: '/gone.mp3', reason: 'not-found' },
      { channel: 'background', path: '/huge.mp4', reason: 'too-large' },
    ]);
    const unexpected = project({ audio: { path: '/locked.mp3', name: 'locked.mp3', durationMs: null } });
    await expect(admitProjectMedia({ admit, isAdmitted: vi.fn() }, unexpected)).resolves.toEqual([
      { channel: 'audio', path: '/locked.mp3', reason: 'unreadable' },
    ]);
  });

  it('reports nothing when everything admits', async () => {
    const admit = vi.fn(async (p: string, kind: ImportKind) => fakeAdmittedFile(p, kind));
    const p = project({ audio: { path: '/music/song.mp3', name: 'song.mp3', durationMs: 1000 } });
    await expect(admitProjectMedia({ admit, isAdmitted: vi.fn() }, p)).resolves.toEqual([]);
  });
});

describe('apps/chord createIpcHandlers: media failures on open', () => {
  it('returns the failures with the opened document and still opens it', async () => {
    const audioProject = project({ audio: { path: '/gone.mp3', name: 'gone.mp3', durationMs: null } });
    const deps = makeDeps({
      projectStore: { read: vi.fn(async (p: string) => ({ project: audioProject, path: p })) },
      admissions: { admit: vi.fn(async () => { throw new MediaAdmissionError('not-found', 'File does not exist'); }) },
    });
    const handlers = createIpcHandlers(deps);

    const document = await handlers[IPC_CHANNELS.openProject]('/tmp/song.lumachord') as { project: unknown; mediaFailures: unknown };

    expect(document.project).toBe(audioProject);
    expect(document.mediaFailures).toEqual([{ channel: 'audio', path: '/gone.mp3', reason: 'not-found' }]);
  });
});

describe('apps/chord createIpcHandlers: crash recovery', () => {
  it('writes a validated document to the recovery store', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    const p = project({ title: 'Unsaved' });

    await handlers[IPC_CHANNELS.writeRecovery]({ project: p, path: null });

    expect(deps.recovery.write).toHaveBeenCalledWith({ project: p, path: null });
  });

  it('drops a recovery path main never approved, so readRecovery cannot hand out write authority for it', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    const p = project();

    await handlers[IPC_CHANNELS.writeRecovery]({ project: p, path: '/Users/x/victim.lumachord' });

    expect(deps.recovery.write).toHaveBeenCalledWith({ project: p, path: null });
  });

  it('keeps a recovery path that was opened or chosen this session', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    const p = project();
    await handlers[IPC_CHANNELS.openProject]('/tmp/song.lumachord');

    await handlers[IPC_CHANNELS.writeRecovery]({ project: p, path: '/tmp/song.lumachord' });

    expect(deps.recovery.write).toHaveBeenCalledWith({ project: p, path: '/tmp/song.lumachord' });
  });

  it('rejects a recovery write whose project is not a valid project', async () => {
    const deps = makeDeps();
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.writeRecovery]({ project: { nope: true }, path: null })).rejects.toThrow();
    expect(deps.recovery.write).not.toHaveBeenCalled();
  });

  it('clears by project id and lists newest first as the store reports', async () => {
    const entries = [{ id: 'b', title: 'B', path: null, savedAt: '2026-01-02T00:00:00.000Z' }];
    const deps = makeDeps({ recovery: { list: vi.fn(async () => entries) } });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.clearRecovery]('a');
    expect(deps.recovery.clear).toHaveBeenCalledWith('a');
    await expect(handlers[IPC_CHANNELS.listRecovery]()).resolves.toEqual(entries);
    await expect(handlers[IPC_CHANNELS.clearRecovery](42)).rejects.toThrow();
  });

  it('reads a snapshot, re-admits its media, reports failures, and re-authorises saving to its project path', async () => {
    const recovered = project({ audio: { path: '/gone.mp3', name: 'gone.mp3', durationMs: null } });
    const deps = makeDeps({
      recovery: { read: vi.fn(async () => ({ project: recovered, path: '/Users/me/song.lumachord' })) },
      admissions: { admit: vi.fn(async () => { throw new MediaAdmissionError('not-found', 'gone'); }) },
    });
    const handlers = createIpcHandlers(deps);

    const document = await handlers[IPC_CHANNELS.readRecovery]('id-1') as { mediaFailures: unknown };
    expect(document.mediaFailures).toEqual([{ channel: 'audio', path: '/gone.mp3', reason: 'not-found' }]);

    // Saving to the recovered path works without a dialog...
    await handlers[IPC_CHANNELS.saveProject]({ project: recovered, path: '/Users/me/song.lumachord' });
    expect(deps.projectStore.write).toHaveBeenCalledWith('/Users/me/song.lumachord', expect.anything());
  });

  it('does not authorise a recovered path that is not a project file', async () => {
    const deps = makeDeps({
      recovery: { read: vi.fn(async () => ({ project: project(), path: '/etc/passwd' })) },
    });
    const handlers = createIpcHandlers(deps);

    await handlers[IPC_CHANNELS.readRecovery]('id-1');
    await expect(handlers[IPC_CHANNELS.saveProject]({ project: project(), path: '/etc/passwd' })).rejects.toThrow(/not opened or chosen/);
  });

  it('returns null when the snapshot is gone', async () => {
    const handlers = createIpcHandlers(makeDeps());
    await expect(handlers[IPC_CHANNELS.readRecovery]('missing')).resolves.toBeNull();
  });
});

describe('apps/chord createIpcHandlers: portable project copies', () => {
  let parent: string;

  beforeEach(async () => {
    parent = await mkdtemp(path.join(tmpdir(), 'chord-ipc-portable-'));
  });

  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  it('copies the validated snapshot, approves the new project path, and reveals only its folder', async () => {
    const deps = makeDeps({ dialogs: {
      showPortableCopyParentDialog: vi.fn(async () => parent),
    } });
    const handlers = createIpcHandlers(deps);
    const source = project({ title: 'Snapshot title' });
    const jobId = '84bc3b62-08d8-4ee2-a41d-dc2f16a66770';

    const result = await handlers[IPC_CHANNELS.portableCopy](jobId, { project: source, path: null }) as { projectPath: string; folderPath: string };
    expect(path.dirname(result.projectPath)).toBe(result.folderPath);
    expect(result.projectPath).toMatch(/Snapshot title\.lumachord$/);
    expect(deps.dialogs.showPortableCopyParentDialog).toHaveBeenCalledWith(null);
    expect(deps.recentProjects.push).toHaveBeenCalledWith(expect.objectContaining({ path: result.projectPath, title: 'Snapshot title' }));

    await expect(handlers[IPC_CHANNELS.openProject](result.projectPath)).resolves.not.toBeNull();
    await handlers[IPC_CHANNELS.revealPath](result.folderPath);
    expect(deps.shellEffects.showItemInFolder).toHaveBeenCalledWith(result.folderPath);
    await expect(handlers[IPC_CHANNELS.revealPath](parent)).rejects.toThrow(/unrecognized path/);
  });

  it('does no writes when the parent chooser is cancelled', async () => {
    const deps = makeDeps({ dialogs: { showPortableCopyParentDialog: vi.fn(async () => null) } });
    const handlers = createIpcHandlers(deps);
    await expect(handlers[IPC_CHANNELS.portableCopy]('84bc3b62-08d8-4ee2-a41d-dc2f16a66770', {
      project: project(), path: null,
    })).resolves.toBeNull();
    expect(await readdir(parent)).toEqual([]);
    expect(deps.recentProjects.push).not.toHaveBeenCalled();
  });

  it('rejects media references that the main process never admitted before creating output', async () => {
    const deps = makeDeps({ dialogs: { showPortableCopyParentDialog: vi.fn(async () => parent) } });
    const handlers = createIpcHandlers(deps);
    const withAudio = project({ audio: { path: '/synthetic/song.mp3', name: 'song.mp3', durationMs: 1000 } });

    await expect(handlers[IPC_CHANNELS.portableCopy]('84bc3b62-08d8-4ee2-a41d-dc2f16a66770', {
      project: withAudio, path: null,
    })).rejects.toThrow(/not admitted by LumaChord/);
    expect(deps.admissions.admit).not.toHaveBeenCalled();
    expect(await readdir(parent)).toEqual([]);
  });

  it('revalidates admitted references and aborts cleanly when one has disappeared', async () => {
    const deps = makeDeps({
      dialogs: { showPortableCopyParentDialog: vi.fn(async () => parent) },
      admissions: {
        isAdmitted: vi.fn(() => true),
        admit: vi.fn(async () => { throw new MediaAdmissionError('not-found', 'gone'); }),
      },
    });
    const handlers = createIpcHandlers(deps);
    const withAudio = project({ audio: { path: '/synthetic/gone.mp3', name: 'gone.mp3', durationMs: 1000 } });

    await expect(handlers[IPC_CHANNELS.portableCopy]('84bc3b62-08d8-4ee2-a41d-dc2f16a66770', {
      project: withAudio, path: null,
    })).rejects.toThrow(/audio media “gone.mp3” \(not-found\)/);
    expect(deps.admissions.admit).toHaveBeenCalledWith('/synthetic/gone.mp3', 'audio');
    expect(await readdir(parent)).toEqual([]);
    expect(deps.recentProjects.push).not.toHaveBeenCalled();
  });

  it('does not use an unapproved renderer path as the destination default', async () => {
    const deps = makeDeps({ dialogs: { showPortableCopyParentDialog: vi.fn(async () => parent) } });
    const handlers = createIpcHandlers(deps);
    await handlers[IPC_CHANNELS.portableCopy]('84bc3b62-08d8-4ee2-a41d-dc2f16a66770', {
      project: project(), path: '/private/not-approved.lumachord',
    });
    expect(deps.dialogs.showPortableCopyParentDialog).toHaveBeenCalledWith(null);
  });

  it('returns once the project is published without waiting for the recent-list update', async () => {
    let finishRecent!: () => void;
    const deps = makeDeps({
      dialogs: { showPortableCopyParentDialog: vi.fn(async () => parent) },
      recentProjects: { push: vi.fn(() => new Promise<RecentProject[]>((resolve) => {
        finishRecent = () => resolve([]);
      })) },
    });
    const handlers = createIpcHandlers(deps);
    const result = await handlers[IPC_CHANNELS.portableCopy]('84bc3b62-08d8-4ee2-a41d-dc2f16a66770', {
      project: project({ title: 'Published' }), path: null,
    });
    expect(result).toMatchObject({ folderPath: expect.any(String), projectPath: expect.any(String) });
    finishRecent();
  });
});
