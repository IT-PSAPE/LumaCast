// @vitest-environment node
import { mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { ProjectStore } from '../../../../packages/stream-host/src/project-store';
import { prepareCollectionIndex, prepareProfileIndex } from '../../../../packages/stream-host/src/project-store-support';
import { MAX_COLLECTION_INDEX_BYTES, MAX_PROFILE_INDEX_BYTES, MAX_PROJECT_BYTES, MAX_RECOVERY_PROJECT_BYTES } from '../../../../packages/stream-host/src/project-validation';

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-project-size-'));
  directories.push(directory);
  return directory;
}

function oversizedProject(): StreamProject {
  const project = createDefaultProject();
  const text = '漢'.repeat(10_000);
  project.scenes[0]!.sources = Array.from({ length: 1120 }, (_, index) => ({
    id: `text-${index}`, name: `Text ${index}`, kind: 'text', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 1920, height: 1080 }, text, color: '#ffffff',
  }));
  return project;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('ProjectStore document sizes', () => {
  it('checks the UTF-8 bytes of the actual formatted index documents at the boundary', () => {
    const overhead = Buffer.byteLength(JSON.stringify({ text: '' }, null, 2));
    for (const [limit, prepare] of [[MAX_COLLECTION_INDEX_BYTES, prepareCollectionIndex], [MAX_PROFILE_INDEX_BYTES, prepareProfileIndex]] as const) {
      const remaining = limit - overhead;
      const text = 'é'.repeat(Math.floor(remaining / 2)) + 'x'.repeat(remaining % 2);
      expect(Buffer.byteLength(prepare({ text }))).toBe(limit);
      expect(() => prepare({ text: `${text}é` })).toThrow('too large to save');
    }
  });

  it('rejects oversized saves and imports before changing the collection or its profile', async () => {
    const directory = await temporaryDirectory();
    const store = new ProjectStore(directory);
    const original = await store.load();
    const folder = path.join(directory, 'scene-collections');
    const files = [`${original.activeCollectionId}.json`, 'index.json', 'profiles.json'].map((file) => path.join(folder, file));
    const before = await Promise.all(files.map((file) => readFile(file, 'utf8')));
    const project = oversizedProject();
    project.output.width = 1280;

    await expect(store.save(original.activeCollectionId, original.activeProfileId, project)).rejects.toThrow('too large to save');
    await expect(store.importCollection('Oversized', project)).rejects.toThrow('too large to save');
    expect(() => store.validateImportedProject(project)).toThrow('too large to save');
    expect(await Promise.all(files.map((file) => readFile(file, 'utf8')))).toEqual(before);
    expect((await new ProjectStore(directory).load()).project.output.width).toBe(original.project.output.width);
  }, 20_000);

  it('opens an oversized collection and saves it after the operator reduces it', async () => {
    const directory = await temporaryDirectory();
    const initial = await new ProjectStore(directory).load();
    const projectPath = path.join(directory, 'scene-collections', `${initial.activeCollectionId}.json`);
    await writeFile(projectPath, JSON.stringify(oversizedProject(), null, 2));
    expect((await stat(projectPath)).size).toBeGreaterThan(MAX_PROJECT_BYTES);

    const store = new ProjectStore(directory);
    const recovered = await store.load();
    expect(recovered.project.scenes[0]!.sources).toHaveLength(1120);
    recovered.project.scenes[0]!.sources.splice(1);
    await store.save(recovered.activeCollectionId, recovered.activeProfileId, recovered.project);
    expect((await stat(projectPath)).size).toBeLessThan(MAX_PROJECT_BYTES);
    expect((await new ProjectStore(directory).load()).project.scenes[0]!.sources).toHaveLength(1);
  }, 20_000);

  it('preserves an oversized legacy file while making it available for recovery', async () => {
    const directory = await temporaryDirectory();
    const legacyPath = path.join(directory, 'scene-collection.json');
    await writeFile(legacyPath, JSON.stringify(oversizedProject()));
    const legacySize = (await stat(legacyPath)).size;
    const store = new ProjectStore(directory);
    const recovered = await store.load();
    expect(recovered.project.scenes[0]!.sources).toHaveLength(1120);
    expect((await stat(legacyPath)).size).toBe(legacySize);
    expect((await new ProjectStore(directory).load()).project.scenes[0]!.sources).toHaveLength(1120);
    recovered.project.scenes[0]!.sources.splice(1);
    await store.save(recovered.activeCollectionId, recovered.activeProfileId, recovered.project);
    expect((await new ProjectStore(directory).load()).project.scenes[0]!.sources).toHaveLength(1);
    expect((await stat(legacyPath)).size).toBe(legacySize);
  }, 20_000);

  it('leaves files beyond the recovery limit untouched', async () => {
    const directory = await temporaryDirectory();
    const legacyPath = path.join(directory, 'scene-collection.json');
    await writeFile(legacyPath, '{}');
    await truncate(legacyPath, MAX_RECOVERY_PROJECT_BYTES + 1);
    await expect(new ProjectStore(directory).load()).rejects.toThrow('128 MiB recovery limit');
    expect((await stat(legacyPath)).size).toBe(MAX_RECOVERY_PROJECT_BYTES + 1);
  });
});
