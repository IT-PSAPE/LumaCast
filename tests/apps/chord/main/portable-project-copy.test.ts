import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyProject } from '../../../../apps/chord/shared/project-schema';
import { MediaAdmissions } from '../../../../apps/chord/main/media-scheme';
import { readProjectFile, writeProjectFileExclusive } from '../../../../apps/chord/main/project-io';
import {
  allocatePortableMediaNames,
  createPortableProjectCopy,
  PortableCopyJobRegistry,
  sanitizePortableComponent,
} from '../../../../apps/chord/main/portable-project-copy';
import { ExportSinkRegistry } from '../../../../apps/chord/main/export-sink';
import { ChordWindowWork } from '../../../../apps/chord/main/window-work';

let root = '';
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

async function setup(): Promise<{ source: string; parent: string }> {
  root = await mkdtemp(path.join(tmpdir(), 'chord-portable-copy-'));
  const source = path.join(root, 'external-media');
  const parent = path.join(root, 'destinations');
  await mkdir(source);
  await mkdir(parent);
  return { source, parent };
}

function projectWithMedia(audioPath: string, imagePath: string) {
  return {
    ...createEmptyProject('2026-11-15T00:00:00.000Z', 'original-id'),
    title: 'Portable Song',
    audio: { path: audioPath, name: 'Audio', durationMs: 3000 },
    background: {
      kind: 'image' as const,
      media: { path: imagePath, name: 'Artwork', durationMs: null },
      fit: 'cover' as const,
      dim: 0,
      blur: 0,
      loop: false,
    },
  };
}

describe('createPortableProjectCopy', () => {
  it('writes relative v2 refs, moves and reopens as a self-contained new project', async () => {
    const { source, parent } = await setup();
    const audioBytes = Buffer.alloc(128 * 1024, 0x5a);
    const imageBytes = Buffer.from('portable-image-bytes');
    const audioPath = path.join(source, 'CON.mp3');
    const imagePath = path.join(source, 'cover image.png');
    await writeFile(audioPath, audioBytes);
    await writeFile(imagePath, imageBytes);
    const original = projectWithMedia(audioPath, imagePath);
    const progress: Array<{ phase: string; bytesCopied: number; bytesTotal: number }> = [];

    const created = await createPortableProjectCopy(parent, original, {
      id: 'copy-id',
      updatedAt: '2026-11-15T01:00:00.000Z',
      sources: [
        { path: audioPath, sizeBytes: audioBytes.byteLength },
        { path: imagePath, sizeBytes: imageBytes.byteLength },
      ],
      signal: new AbortController().signal,
      onProgress: (update) => progress.push(update),
    });

    const onDisk = JSON.parse(await readFile(created.projectPath, 'utf8'));
    expect(onDisk.audio.path).toBe('Media/_CON.mp3');
    expect(onDisk.background.media.path).toBe('Media/cover image.png');
    expect(onDisk.audio.path).not.toMatch(/^[A-Za-z]:[\\/]|^\//);
    expect(onDisk.background.media.path).not.toContain('\\');
    expect(onDisk.id).toBe('copy-id');
    expect(onDisk.createdAt).toBe(original.createdAt);
    expect(onDisk.updatedAt).toBe('2026-11-15T01:00:00.000Z');
    expect(await readFile(path.join(created.folderPath, 'Media', '_CON.mp3'))).toEqual(audioBytes);
    expect(await readFile(path.join(created.folderPath, 'Media', 'cover image.png'))).toEqual(imageBytes);

    const moved = path.join(parent, 'Moved Portable Song');
    await rename(created.folderPath, moved);
    const reopened = await readProjectFile(path.join(moved, path.basename(created.projectPath)));
    expect(reopened.project.id).toBe('copy-id');
    expect(reopened.project.audio?.path).toBe(path.join(moved, 'Media', '_CON.mp3'));
    expect(reopened.project.background.kind === 'image' && reopened.project.background.media.path)
      .toBe(path.join(moved, 'Media', 'cover image.png'));

    const admissions = new MediaAdmissions();
    await admissions.admit(reopened.project.audio!.path, 'audio');
    if (reopened.project.background.kind !== 'color') {
      await admissions.admit(reopened.project.background.media.path, 'image');
    }
    expect(admissions.isAdmitted(reopened.project.audio!.path)).toBe(true);
    expect(await readFile(audioPath)).toEqual(audioBytes);
    expect(await readFile(imagePath)).toEqual(imageBytes);
    expect(progress.some((item) => item.phase === 'copying' && item.bytesCopied > 0)).toBe(true);
    expect(progress.at(-1)).toMatchObject({ phase: 'writing-project', bytesCopied: audioBytes.byteLength + imageBytes.byteLength });
  });

  it('sanitizes reserved names and resolves collisions without platform-dependent overwrites', () => {
    const names = allocatePortableMediaNames([
      '/one/Mix?.MP3',
      '/two/mix_.mp3',
      '/three/CON.mp3',
      '/four/../LPT1.wav',
    ]);
    expect(names).toEqual(['Mix_.MP3', 'mix_ (2).mp3', '_CON.mp3', '_LPT1.wav']);
    expect(new Set(names.map((name) => name.normalize('NFC').toLowerCase())).size).toBe(names.length);
    expect(names.every((name) => !name.includes('/') && !name.includes('\\'))).toBe(true);
  });

  it('caps Unicode filenames by UTF-8 bytes and UTF-16 units', async () => {
    const title = '🎼'.repeat(100);
    const safeTitle = sanitizePortableComponent(title);
    const mediaName = allocatePortableMediaNames([`/${title}.wav`])[0]!;
    expect(Buffer.byteLength(safeTitle, 'utf8')).toBeLessThanOrEqual(180);
    expect(safeTitle.length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(mediaName, 'utf8')).toBeLessThan(255);
    expect(mediaName.length).toBeLessThan(255);

    const { parent } = await setup();
    const project = { ...createEmptyProject('2026-11-15T00:00:00.000Z', 'unicode'), title };
    const copy = await createPortableProjectCopy(parent, project, {
      id: 'unicode-copy', updatedAt: project.updatedAt, sources: [],
      signal: new AbortController().signal, onProgress: () => {},
    });
    expect(Buffer.byteLength(path.basename(copy.folderPath), 'utf8')).toBeLessThan(255);
    expect(path.basename(copy.folderPath).length).toBeLessThan(255);
    expect(Buffer.byteLength(path.basename(copy.projectPath), 'utf8')).toBeLessThan(255);
    expect(path.basename(copy.projectPath).length).toBeLessThan(255);
    expect((await readProjectFile(copy.projectPath)).project.id).toBe('unicode-copy');
  });

  it('removes only its own output after cancellation or project-write failure', async () => {
    const { source, parent } = await setup();
    const audioPath = path.join(source, 'song.mp3');
    await writeFile(audioPath, Buffer.alloc(512 * 1024, 0x7b));
    await writeFile(path.join(parent, 'keep.txt'), 'keep this file');
    const project = {
      ...createEmptyProject('2026-11-15T00:00:00.000Z', 'original-id'),
      title: 'Song',
      audio: { path: audioPath, name: 'song.mp3', durationMs: 1000 },
    };

    const controller = new AbortController();
    await expect(createPortableProjectCopy(parent, project, {
      id: 'cancelled-copy',
      updatedAt: '2026-11-15T01:00:00.000Z',
      sources: [{ path: audioPath, sizeBytes: 512 * 1024 }],
      signal: controller.signal,
      onProgress: (update) => { if (update.phase === 'copying' && update.bytesCopied > 0) controller.abort(); },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readdir(parent)).toEqual(['keep.txt']);

    await expect(createPortableProjectCopy(parent, project, {
      id: 'failed-copy',
      updatedAt: '2026-11-15T01:00:00.000Z',
      sources: [{ path: audioPath, sizeBytes: 512 * 1024 }],
      signal: new AbortController().signal,
      onProgress: () => {},
      writeProject: async () => { throw new Error('disk full'); },
    })).rejects.toThrow('disk full');
    expect(await readdir(parent)).toEqual(['keep.txt']);
    expect(await readFile(path.join(parent, 'keep.txt'), 'utf8')).toBe('keep this file');
    expect((await readFile(audioPath)).byteLength).toBe(512 * 1024);
  });

  it('removes the published project too when cancellation arrives during its write', async () => {
    const { parent } = await setup();
    const project = { ...createEmptyProject('2026-11-15T00:00:00.000Z', 'original-id'), title: 'Song' };
    const controller = new AbortController();
    await expect(createPortableProjectCopy(parent, project, {
      id: 'cancelled-during-write',
      updatedAt: '2026-11-15T01:00:00.000Z',
      sources: [],
      signal: controller.signal,
      onProgress: () => {},
      writeProject: async (filePath, portableProject, onPublished) => {
        await writeProjectFileExclusive(filePath, portableProject, onPublished);
        controller.abort();
      },
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readdir(parent)).toEqual([]);
  });

  it('rejects a source whose size changed after main validated it', async () => {
    const { source, parent } = await setup();
    const audioPath = path.join(source, 'song.mp3');
    await writeFile(audioPath, Buffer.from('changed'));
    const project = {
      ...createEmptyProject('2026-11-15T00:00:00.000Z', 'original-id'),
      title: 'Song',
      audio: { path: audioPath, name: 'song.mp3', durationMs: 1000 },
    };
    await expect(createPortableProjectCopy(parent, project, {
      id: 'stale-admission',
      updatedAt: project.updatedAt,
      sources: [{ path: audioPath, sizeBytes: 5 }],
      signal: new AbortController().signal,
      onProgress: () => {},
    })).rejects.toThrow(/changed after it was validated/);
    expect(await readdir(parent)).toEqual([]);
  });

  it('never replaces or removes a project file created concurrently at publication', async () => {
    const { parent } = await setup();
    const project = { ...createEmptyProject('2026-11-15T00:00:00.000Z', 'original-id'), title: 'Song' };
    await expect(createPortableProjectCopy(parent, project, {
      id: 'concurrent-copy',
      updatedAt: project.updatedAt,
      sources: [],
      signal: new AbortController().signal,
      onProgress: () => {},
      writeProject: async (filePath, portableProject, onPublished) => {
        await writeFile(filePath, 'created by another process');
        await writeProjectFileExclusive(filePath, portableProject, onPublished);
      },
    })).rejects.toThrow(/Could not fully remove the incomplete portable copy/);

    const packagePath = path.join(parent, 'Song (Portable)');
    expect(await readFile(path.join(packagePath, 'Song.lumachord'), 'utf8')).toBe('created by another process');
  });

  it('creates a new package directory instead of replacing an earlier copy', async () => {
    const { parent } = await setup();
    const project = { ...createEmptyProject('2026-11-15T00:00:00.000Z', 'source'), title: 'Song' };
    const create = (id: string) => createPortableProjectCopy(parent, project, {
      id,
      updatedAt: project.updatedAt,
      sources: [],
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    const first = await create('copy-a');
    const second = await create('copy-b');
    expect(first.folderPath).not.toBe(second.folderPath);
    expect(path.basename(first.folderPath)).toBe('Song (Portable)');
    expect(path.basename(second.folderPath)).toBe('Song (Portable) (2)');
    expect((await readProjectFile(first.projectPath)).project.id).toBe('copy-a');
    expect((await readProjectFile(second.projectPath)).project.id).toBe('copy-b');
  });
});

describe('portable copy window work retirement', () => {
  it('aborts and drains an active copy before window resources retire', async () => {
    const registry = new PortableCopyJobRegistry(() => {});
    const resources = new ChordWindowWork(new ExportSinkRegistry(), registry);
    let finish!: () => void;
    let aborted = false;
    const job = registry.run('job', (signal) => new Promise<void>((resolve) => {
      aborted = signal.aborted;
      finish = resolve;
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
    }));

    const retired = resources.retire();
    await Promise.resolve();
    expect(aborted).toBe(true);
    let drained = false;
    void retired.then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    finish();
    await retired;
    await job;
    expect(drained).toBe(true);
    await expect(registry.run('later', async () => undefined)).rejects.toThrow(/closing/);
  });

  it('retries failed export retirement instead of caching the rejection', async () => {
    let attempts = 0;
    const exports = {
      open: async (filePath: string) => ({ id: 'sink', path: filePath }),
      write: async () => {},
      close: async () => {},
      abort: async () => {},
      retire: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('temporary cleanup failure');
      },
    } as unknown as ExportSinkRegistry;
    const resources = new ChordWindowWork(exports, new PortableCopyJobRegistry(() => {}));
    await expect(resources.retire()).rejects.toThrow('temporary cleanup failure');
    await expect(resources.retire()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });
});
