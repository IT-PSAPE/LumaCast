import { expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RecordingOutputSettings } from '@lumacast/stream-model';
import { RecordingStore } from '../../../packages/stream-host/src/recording-store';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

const settings: RecordingOutputSettings = {
  container: 'webm', frameRate: 30, videoBitrateKbps: 8000, audioBitrateKbps: 160,
  audioTracks: [], rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60,
  hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

it('drains concurrent recording writes before publishing in order', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-recording-'));
  try {
    const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
    const session = (await store.open(settings))!;
    const writes = [store.write(session.id, 0, Buffer.from('first')), store.write(session.id, 0, Buffer.from('second'))];
    const closing = store.close(session.id);
    await Promise.all(writes);
    expect(await closing).toBe(session.name);
    expect(await readFile(path.join(directory, session.name), 'utf8')).toBe('firstsecond');
    expect(store.activeCount).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('preserves captured data when publication would overwrite an existing file', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-recovery-'));
  try {
    const store = new RecordingStore(() => ({ isDestroyed: () => false }) as never, directory);
    const session = (await store.open(settings))!;
    await store.write(session.id, 0, Buffer.from('captured'));
    await writeFile(path.join(directory, session.name), 'existing');
    await expect(store.close(session.id)).rejects.toThrow('Recovery WebM files');
    expect(await readFile(path.join(directory, session.name), 'utf8')).toBe('existing');
    const [recovery] = await store.listRecoveryFiles();
    expect(await readFile(path.join(directory, recovery!.name), 'utf8')).toBe('captured');
    const restored = await store.recoverFile(recovery!.name);
    expect(await readFile(path.join(directory, restored), 'utf8')).toBe('captured');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
