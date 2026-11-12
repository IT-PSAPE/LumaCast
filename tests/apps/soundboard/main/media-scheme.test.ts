import { mkdtemp, mkdir, rm, writeFile, symlink, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SoundLibrary } from '../../../../apps/soundboard/shared/desktop-api';
import { LibraryStore } from '../../../../apps/soundboard/main/library-store';
import { createMediaProtocolHandler, MEDIA_SCHEME } from '../../../../apps/soundboard/main/media-scheme';

const lookupIn = (library: SoundLibrary) => async (soundId: string) =>
  library.boards.flatMap((board) => board.sounds).find((item) => item.id === soundId)?.fileName;

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe('soundboard media scheme', () => {
  it('streams only manifest sounds and supports byte ranges', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-media-'));
    roots.push(root);
    await mkdir(path.join(root, 'audio'));
    const id = '26a00123-1234-4234-8234-123456789012';
    const sound = { id, name: 'Test', fileName: `${id}.wav` };
    await writeFile(path.join(root, 'audio', sound.fileName), Buffer.from('hello'));
    const library: SoundLibrary = { version: 2, boards: [{ id: '26a00123-1234-4234-8234-123456789013', name: 'Board', sounds: [sound] }] };
    const handle = createMediaProtocolHandler(root, lookupIn(library));
    const response = await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`, { headers: { range: 'bytes=1-3' } }));
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 1-3/5');
    expect(await response.text()).toBe('ell');
    const suffix = await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`, { headers: { range: 'bytes=-2' } }));
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe('lo');
    const head = await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`, { method: 'HEAD', headers: { range: 'bytes=0-0' } }));
    expect(head.status).toBe(206);
    expect(head.headers.get('content-length')).toBe('1');
    expect(await head.text()).toBe('');
    const invalidRange = await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`, { headers: { range: 'bytes=9-10' } }));
    expect(invalidRange.status).toBe(416);
    await unlink(path.join(root, 'audio', sound.fileName));
    expect((await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`))).status).toBe(404);
    expect((await handle(new Request(`${MEDIA_SCHEME}://audio/26a00123-1234-4234-8234-123456789014`))).status).toBe(404);
    expect((await handle(new Request(`${MEDIA_SCHEME}://audio/%2e%2e%2fsecret`))).status).toBe(403);
  });

  it('rejects a symlink even when a library entry points to the managed filename', async (context) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-media-'));
    roots.push(root);
    await mkdir(path.join(root, 'audio'));
    const id = '26a00123-1234-4234-8234-123456789012';
    const sound = { id, name: 'Test', fileName: `${id}.wav` };
    const outside = path.join(root, 'outside.wav');
    await writeFile(outside, 'secret');
    try {
      await symlink(outside, path.join(root, 'audio', sound.fileName));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') context.skip();
      throw error;
    }
    const library: SoundLibrary = { version: 2, boards: [{ id: '26a00123-1234-4234-8234-123456789013', name: 'Board', sounds: [sound] }] };
    const handle = createMediaProtocolHandler(root, lookupIn(library));
    expect((await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`))).status).toBe(403);
  });

  it('rejects a library file name that is not the managed <id>.<audio extension> name', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-media-'));
    roots.push(root);
    await mkdir(path.join(root, 'audio'));
    const id = '26a00123-1234-4234-8234-123456789012';
    for (const fileName of [`${id}.txt`, `other.wav`, `${id}.wav/../x.wav`, `${id}`]) {
      const handle = createMediaProtocolHandler(root, async () => fileName);
      expect((await handle(new Request(`${MEDIA_SCHEME}://audio/${id}`))).status).toBe(403);
    }
    // Query strings and non-audio hosts never reach the lookup.
    const lookup = vi.fn(async () => `${id}.wav`);
    const handle = createMediaProtocolHandler(root, lookup);
    expect((await handle(new Request(`${MEDIA_SCHEME}://audio/${id}?x=1`))).status).toBe(403);
    expect((await handle(new Request(`${MEDIA_SCHEME}://other/${id}`))).status).toBe(403);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not load or clone the library per range request, and follows removal and undo', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'soundboard-media-'));
    roots.push(root);
    const store = new LibraryStore(root);
    const handle = createMediaProtocolHandler(root, (soundId) => store.soundFileName(soundId));
    const source = path.join(root, 'door.wav');
    await writeFile(source, Buffer.from('hello world'));
    const board = (await store.createBoard('Effects')).boards[0]!;
    const sound = (await store.importSounds(board.id, [source])).boards[0]!.sounds[0]!;
    const request = (range: string) => handle(new Request(`${MEDIA_SCHEME}://audio/${sound.id}`, { headers: { range } }));

    const load = vi.spyOn(store, 'load');
    for (let offset = 0; offset < 8; offset += 1) {
      const response = await request(`bytes=${offset}-${offset}`);
      expect(response.status).toBe(206);
      expect(await response.text()).toBe('hello world'[offset]);
    }
    expect(load).not.toHaveBeenCalled();

    await store.removeSound(board.id, sound.id);
    expect((await request('bytes=0-1')).status).toBe(404);
    await store.undoRemoval();
    const restored = await request('bytes=0-4');
    expect(restored.status).toBe(206);
    expect(await restored.text()).toBe('hello');
    expect(load).not.toHaveBeenCalled();
  });
});
