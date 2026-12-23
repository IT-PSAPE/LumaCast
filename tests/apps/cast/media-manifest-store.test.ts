import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManifestStore, createSourceFingerprint } from '../../../apps/cast/main/media-derivatives/manifest-store';
import type { SourceDescriptor } from '../../../apps/cast/main/media-derivatives/types';
import { MANIFEST_SAVE_INTERVAL_MS, MAX_MANIFEST_BYTES } from '../../../apps/cast/main/media-derivatives/constants';
import { managedMediaRegistry } from '../../../apps/cast/main/media-capability';

let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-manifest-')); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  managedMediaRegistry.revokeAll();
  fs.rmSync(directory, { recursive: true, force: true });
});

function descriptor(): SourceDescriptor {
  const sourceFingerprint = createSourceFingerprint('asset', '/media/photo.png', 100, 42);
  return {
    asset: { id: 'asset', src: '/media/photo.png', type: 'image' },
    filePath: '/media/photo.png', size: 100, mtimeMs: 42, sourceFingerprint,
    jobKey: `asset\0${sourceFingerprint}`,
  } as SourceDescriptor;
}

describe('thumbnail manifest storage', () => {
  it('persists and reloads a thumbnail, rejects unsafe lookup names and revokes replaced grants', () => {
    const store = new ManifestStore(directory);
    const item = descriptor();
    const name = `${item.sourceFingerprint}.png`;
    const file = store.writeThumbnailFile(`../${name}`, Buffer.from('thumbnail'));
    expect(file).toBe(path.join(store.thumbsDir, name));
    expect(fs.readFileSync(file, 'utf8')).toBe('thumbnail');
    store.writeEntry(item, name);
    const loaded = new ManifestStore(directory);
    expect(loaded.hasEntry('asset')).toBe(true);
    expect(loaded.getEntry('asset')).toMatchObject({ assetId: 'asset', fileName: name, sourceFingerprint: item.sourceFingerprint });
    expect(loaded.getEntry('absent')).toBeNull();
    const grant = managedMediaRegistry.grant(file, 'image')!;
    loaded.revokeStaleThumbnailGrant(null, name);
    loaded.revokeStaleThumbnailGrant(name, name);
    expect(managedMediaRegistry.resolve(grant).ok).toBe(true);
    loaded.revokeStaleThumbnailGrant(name, null);
    expect(managedMediaRegistry.resolve(grant)).toEqual({ ok: false, reason: 'revoked-id' });
    loaded.deleteEntry('asset');
    loaded.writeManifest();
    loaded.removeFileBestEffort(file);
    loaded.removeFileBestEffort(file);
    expect(new ManifestStore(directory).hasEntry('asset')).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps every thumbnail of a large library, and saves a run of them together', () => {
    vi.useFakeTimers();
    const store = new ManifestStore(directory);
    const save = vi.spyOn(fs, 'renameSync');
    const add = (index: number) => {
      const sourceFingerprint = createSourceFingerprint(`asset-${index}`, '/media/photo.png', 100, 42);
      store.writeEntry({ ...descriptor(), asset: { ...descriptor().asset, id: `asset-${index}` }, sourceFingerprint }, `${sourceFingerprint}.png`);
    };
    for (let index = 0; index < 5000; index += 1) add(index);
    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MANIFEST_SAVE_INTERVAL_MS);
    expect(save).toHaveBeenCalledTimes(2);
    expect(fs.statSync(store.manifestPath).size).toBeGreaterThan(1024 * 1024);
    const reopened = new ManifestStore(directory);
    expect(reopened.getEntry('asset-0')).not.toBeNull();
    expect(reopened.getEntry('asset-4999')).not.toBeNull();

    add(5000);
    store.flush();
    store.flush();
    expect(save).toHaveBeenCalledTimes(3);
    expect(new ManifestStore(directory).hasEntry('asset-5000')).toBe(true);
  });

  it('refuses to expose invalid names or mismatched fingerprints even if an entry was written', () => {
    const store = new ManifestStore(directory);
    const item = descriptor();
    store.writeEntry(item, 'not-a-thumbnail.png');
    expect(store.hasEntry('asset')).toBe(true);
    expect(store.getEntry('asset')).toBeNull();
    store.writeEntry(item, `${'a'.repeat(40)}.png`);
    expect(store.getEntry('asset')).toBeNull();
    store.writeEntry({ ...item, sourceFingerprint: 'invalid' }, `${item.sourceFingerprint}.png`);
    expect(store.getEntry('asset')).toBeNull();
  });

  it.each(['invalid-json', 'invalid-document', 'bad-entry', 'traversal', 'fingerprint-mismatch', 'oversized'])(
    'quarantines %s manifests and starts with an empty cache', (kind) => {
      const store = new ManifestStore(directory);
      const item = descriptor();
      const entry = {
        assetId: 'asset', use: 'thumbnail', source: item.asset.src, sourceSize: 100, sourceMtimeMs: 42,
        sourceFingerprint: item.sourceFingerprint, fileName: `${item.sourceFingerprint}.png`,
      };
      let contents: string;
      if (kind === 'invalid-json') contents = '{';
      else if (kind === 'invalid-document') contents = JSON.stringify({ entries: [] });
      else if (kind === 'oversized') contents = ' '.repeat(MAX_MANIFEST_BYTES + 1);
      else {
        const invalid = kind === 'bad-entry' ? null
          : kind === 'traversal' ? { ...entry, fileName: `../${entry.fileName}` }
          : { ...entry, fileName: `${'a'.repeat(40)}.png` };
        contents = JSON.stringify({ entries: { 'asset:thumbnail': invalid } });
      }
      fs.writeFileSync(store.manifestPath, contents);
      const loaded = new ManifestStore(directory);
      expect(loaded.hasEntry('asset')).toBe(false);
      expect(fs.existsSync(store.manifestPath)).toBe(false);
      expect(fs.readdirSync(store.thumbsDir).some((name) => name.startsWith('manifest.json.invalid-'))).toBe(true);
    },
  );

  it('keeps cache failures best-effort when quarantining or removing files', () => {
    const store = new ManifestStore(directory);
    fs.writeFileSync(store.manifestPath, '{');
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('read-only'); });
    expect(new ManifestStore(directory).hasEntry('asset')).toBe(false);
    vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('read-only'); });
    expect(() => store.removeFileBestEffort('missing')).not.toThrow();
  });
});
