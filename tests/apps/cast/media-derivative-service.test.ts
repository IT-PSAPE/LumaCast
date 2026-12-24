import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaDerivativeService } from '../../../apps/cast/main/media-derivatives/service';
import { managedMediaRegistry } from '../../../apps/cast/main/media-capability';
import { MAX_FALLBACK_TOKEN_COUNT, MAX_SOURCE_RACE_RETRIES } from '../../../apps/cast/main/media-derivatives/constants';

const native = vi.hoisted(() => ({
  createFromBuffer: vi.fn(),
  createFromPath: vi.fn(),
  createThumbnailFromPath: vi.fn(),
  parseFile: vi.fn(),
}));
vi.mock('electron', () => ({ nativeImage: native }));
vi.mock('music-metadata', () => ({ parseFile: native.parseFile }));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
function setPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { ...platform, value });
}

function png(width = 640, height = 480) {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function image(empty = false, output = png(360, 270)) {
  const resized = { toPNG: () => output };
  return {
    isEmpty: () => empty,
    getSize: () => ({ width: 640, height: 480 }),
    resize: vi.fn(() => resized),
    toPNG: () => output,
  };
}

const opened: MediaDerivativeService[] = [];
let directory: string;
let source: string;
let asset: { id: string; type: 'image'; src: string };
let repo: {
  getMediaAsset: ReturnType<typeof vi.fn>;
  updateMediaAssetMetadata: ReturnType<typeof vi.fn>;
  buildMediaAssetPatch: ReturnType<typeof vi.fn>;
};
const patch = { version: 1, upserts: { mediaAssets: [{ id: 'asset' }] }, deletes: {} };

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-derivative-service-'));
  source = path.join(directory, 'source.png');
  fs.writeFileSync(source, png());
  asset = { id: 'asset', type: 'image', src: source };
  repo = {
    getMediaAsset: vi.fn(async () => asset),
    updateMediaAssetMetadata: vi.fn(async () => null),
    buildMediaAssetPatch: vi.fn(async () => patch),
  };
  native.createFromBuffer.mockImplementation(() => image());
  native.createFromPath.mockImplementation((file: string) => image(!fs.existsSync(file) || fs.readFileSync(file)[0] !== 0x89));
  native.createThumbnailFromPath.mockImplementation(async () => image());
  setPlatform('darwin');
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.resetAllMocks();
  managedMediaRegistry.revokeAll();
  for (const derivatives of opened.splice(0)) derivatives.flush();
  fs.rmSync(directory, { recursive: true, force: true });
});

function service() {
  const derivatives = new MediaDerivativeService(repo as never, directory);
  opened.push(derivatives);
  return derivatives;
}

describe('media derivative service', () => {
  it('generates, attaches, reuses and invalidates a thumbnail after the source changes', async () => {
    const derivatives = service();
    const progress = vi.fn();
    const stop = derivatives.onProgress(progress);
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'ready', patch });
    expect(repo.updateMediaAssetMetadata).toHaveBeenCalledWith('asset', source, {
      width: 640, height: 480, duration: null, codec: null,
    });
    const attached = derivatives.attachToResult({ ...patch, upserts: { mediaAssets: [asset] } }) as {
      upserts: { mediaAssets: Array<{ thumbnailSrc: string }> };
    };
    const thumbnail = attached.upserts.mediaAssets[0]!.thumbnailSrc;
    expect(fs.readFileSync(thumbnail)).toEqual(png(360, 270));
    const grant = managedMediaRegistry.grant(thumbnail, 'image')!;
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    expect(native.createThumbnailFromPath).toHaveBeenCalledTimes(1);

    fs.appendFileSync(source, 'changed');
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    expect(native.createThumbnailFromPath).toHaveBeenCalledTimes(2);
    expect(managedMediaRegistry.resolve(grant)).toEqual({ ok: false, reason: 'revoked-id' });
    expect(fs.existsSync(thumbnail)).toBe(false);
    const latest = derivatives.attachToResult({ mediaAssets: [asset], slides: [], slideElements: [] }) as {
      mediaAssets: Array<{ thumbnailSrc: string }>;
    };
    const latestFile = latest.mediaAssets[0]!.thumbnailSrc;
    expect(latestFile).not.toBe(thumbnail);
    derivatives.invalidateMany(['asset', 'asset', '', 'missing']);
    expect(fs.existsSync(latestFile)).toBe(false);
    expect(derivatives.attachToResult({ mediaAssets: [{ ...asset, thumbnailSrc: latestFile }], slides: [], slideElements: [] }))
      .toMatchObject({ mediaAssets: [{ thumbnailSrc: null }] });
    expect(progress).toHaveBeenCalled();
    stop();
  });

  it.each(['missing', 'corrupt', 'directory'] as const)('rebuilds a %s cached thumbnail', async (damage) => {
    const derivatives = service();
    await derivatives.ensure('asset');
    const attached = derivatives.attachToResult({ mediaAssets: [asset], slides: [], slideElements: [] }) as {
      mediaAssets: Array<{ thumbnailSrc: string }>;
    };
    const thumbnail = attached.mediaAssets[0]!.thumbnailSrc;
    fs.rmSync(thumbnail);
    if (damage === 'corrupt') fs.writeFileSync(thumbnail, 'bad');
    if (damage === 'directory') {
      fs.mkdirSync(thumbnail);
      await expect(derivatives.ensure('asset')).rejects.toThrow();
      // A cache entry must never recursively remove a directory.
      expect(fs.statSync(thumbnail).isDirectory()).toBe(true);
      fs.rmdirSync(thumbnail);
    }
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    expect(native.createThumbnailFromPath).toHaveBeenCalledTimes(damage === 'directory' ? 3 : 2);
  });

  it('handles missing, remote and non-file sources and preserves metadata patches', async () => {
    const derivatives = service();
    repo.getMediaAsset.mockResolvedValueOnce(null);
    await expect(derivatives.ensure('missing')).resolves.toEqual({ assetId: 'missing', status: 'missing' });
    asset.src = 'https://example.test/photo.png';
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'missing' });
    asset.src = directory;
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'missing' });
    asset.src = path.join(directory, 'gone');
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'missing' });
    asset.src = source;
    const events: unknown[] = [];
    derivatives.onProgress((event) => events.push(event));
    repo.updateMediaAssetMetadata.mockResolvedValue(patch);
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'ready', patch });
    expect(events).toContainEqual(expect.objectContaining({ patch }));
    expect(repo.buildMediaAssetPatch).not.toHaveBeenCalled();
  });

  it('retries source races and stops after the bounded retry limit', async () => {
    const derivatives = service();
    repo.updateMediaAssetMetadata.mockImplementation(async () => {
      fs.appendFileSync(source, 'x');
      return null;
    });
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'failed' });
    expect(repo.updateMediaAssetMetadata).toHaveBeenCalledTimes(MAX_SOURCE_RACE_RETRIES);
    expect(native.createThumbnailFromPath).not.toHaveBeenCalled();
  });

  it('retries a source changed during thumbnail generation', async () => {
    const derivatives = service();
    native.createThumbnailFromPath.mockImplementationOnce(async () => {
      fs.appendFileSync(source, 'changed during build');
      return image();
    });
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    expect(native.createThumbnailFromPath).toHaveBeenCalledTimes(2);
    expect(repo.updateMediaAssetMetadata).toHaveBeenCalledTimes(2);
  });

  it('publishes background completion and attaches unchanged assets without creating new rows', async () => {
    const derivatives = service();
    const events: Array<{ total: number; completed: number; failed: number; active: number }> = [];
    const finished = new Promise<void>((resolve) => {
      derivatives.onProgress((event) => {
        events.push(event);
        if (event.total === 2 && event.completed + event.failed === 2 && event.active === 0) resolve();
      });
    });
    repo.getMediaAsset.mockImplementation(async (id: string) => id === 'asset' ? asset : null);
    derivatives.schedule('asset');
    derivatives.scheduleBatch(['missing']);
    await finished;
    expect(events.at(-1)).toMatchObject({ completed: 1, failed: 1, total: 2, active: 0 });
    const snapshot = { mediaAssets: [asset], slides: [], slideElements: [] };
    const attached = derivatives.attachToResult(snapshot) as { mediaAssets: Array<typeof asset & { thumbnailSrc: string }> };
    const unchanged = attached.mediaAssets[0]!;
    expect(derivatives.attachToResult({ ...snapshot, mediaAssets: [unchanged] }))
      .toMatchObject({ mediaAssets: [unchanged] });
    expect((derivatives.attachToResult({ ...snapshot, mediaAssets: [unchanged] }) as typeof snapshot).mediaAssets[0]).toBe(unchanged);
    expect(derivatives.attachToResult({ ...snapshot, mediaAssets: [{ ...asset, src: 'changed' }] }))
      .toMatchObject({ mediaAssets: [{ src: 'changed' }] });
    derivatives.invalidateMany(['']);
  });

  it('names only the assets whose thumbnail, details or file need another look', async () => {
    const known = { ...asset, width: 640, height: 480 } as never;
    const derivatives = service();
    await expect(derivatives.unfinished([known])).resolves.toEqual(['asset']);
    await derivatives.ensure('asset');
    repo.getMediaAsset.mockClear();
    await expect(derivatives.unfinished([known])).resolves.toEqual([]);
    expect(repo.getMediaAsset).not.toHaveBeenCalled();
    await expect(derivatives.unfinished([asset as never])).resolves.toEqual(['asset']);
    const { mediaAssets: [{ thumbnailSrc }] } = derivatives.attachToResult({ mediaAssets: [asset], slides: [], slideElements: [] }) as {
      mediaAssets: [{ thumbnailSrc: string }];
    };
    const bytes = fs.readFileSync(thumbnailSrc);
    fs.rmSync(thumbnailSrc);
    await expect(derivatives.unfinished([known])).resolves.toEqual(['asset']);
    fs.writeFileSync(thumbnailSrc, bytes);
    await expect(derivatives.unfinished([known])).resolves.toEqual([]);
    fs.appendFileSync(source, 'changed');
    await expect(derivatives.unfinished([known])).resolves.toEqual(['asset']);
  });

  it('retries when the source changes during metadata probing or cache validation', async () => {
    const derivatives = service();
    let reads = 0;
    repo.getMediaAsset.mockImplementation(async () => {
      reads += 1;
      if (reads === 2) fs.appendFileSync(source, 'during probe');
      return asset;
    });
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    expect(repo.updateMediaAssetMetadata).toHaveBeenCalledOnce();
    reads = 0;
    repo.getMediaAsset.mockImplementation(async () => {
      reads += 1;
      if (reads === 4) fs.appendFileSync(source, 'during cache validation');
      return asset;
    });
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    expect(native.createThumbnailFromPath).toHaveBeenCalledTimes(2);
  });

  it('finishes audio without artwork and propagates repository failures for later retry', async () => {
    const derivatives = service();
    repo.getMediaAsset.mockResolvedValue({ ...asset, type: 'audio' });
    native.parseFile.mockResolvedValue({ format: { trackInfo: [], duration: 4 }, common: {} });
    await expect(derivatives.ensure('asset')).resolves.toEqual({ assetId: 'asset', status: 'ready', patch });
    expect(native.createThumbnailFromPath).not.toHaveBeenCalled();
    repo.getMediaAsset.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(derivatives.ensure('asset')).rejects.toThrow('database unavailable');
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
  });

  it('accepts one validated fallback upload and rejects stale, malformed or excessive outputs', async () => {
    setPlatform('linux');
    const derivatives = service();
    const result = await derivatives.ensure('asset');
    expect(result).toMatchObject({ assetId: 'asset', status: 'needs-upload' });
    if (result.status !== 'needs-upload' || !result.generationToken || !result.sourceFingerprint) throw new Error('Expected fallback');
    const { generationToken, sourceFingerprint } = result;
    await expect(derivatives.uploadFallback('asset', generationToken, sourceFingerprint, Buffer.from('bad')))
      .rejects.toThrow('supported');
    await expect(derivatives.uploadFallback('other', generationToken, sourceFingerprint, png())).rejects.toThrow('token');
    await expect(derivatives.uploadFallback('asset', generationToken, 'wrong', png())).rejects.toThrow('token');
    native.createFromBuffer.mockReturnValueOnce(image(true));
    await expect(derivatives.uploadFallback('asset', generationToken, sourceFingerprint, png())).rejects.toThrow('decodable');
    native.createFromBuffer.mockReturnValueOnce(image(false, Buffer.alloc(2 * 1024 * 1024 + 1)));
    await expect(derivatives.uploadFallback('asset', generationToken, sourceFingerprint, png())).rejects.toThrow('output exceeds');
    await expect(derivatives.uploadFallback('asset', generationToken, sourceFingerprint, png()))
      .resolves.toEqual({ assetId: 'asset', status: 'ready', patch });
    await expect(derivatives.uploadFallback('asset', generationToken, sourceFingerprint, png())).rejects.toThrow('token');
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
  });

  it('replaces a thumbnail generated while an older fallback upload was pending', async () => {
    const timestamp = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(source, timestamp, timestamp);
    const derivatives = service();
    native.createThumbnailFromPath.mockResolvedValueOnce(image(true));
    const fallback = await derivatives.ensure('asset');
    if (fallback.status !== 'needs-upload' || !fallback.generationToken || !fallback.sourceFingerprint) throw new Error('Expected fallback');
    fs.appendFileSync(source, 'new source');
    await expect(derivatives.ensure('asset')).resolves.toMatchObject({ status: 'ready' });
    const attached = derivatives.attachToResult({ mediaAssets: [asset], slides: [], slideElements: [] }) as {
      mediaAssets: Array<{ thumbnailSrc: string }>;
    };
    const previous = attached.mediaAssets[0]!.thumbnailSrc;
    const grant = managedMediaRegistry.grant(previous, 'image')!;
    fs.writeFileSync(source, png());
    fs.utimesSync(source, timestamp, timestamp);
    await expect(derivatives.uploadFallback('asset', fallback.generationToken, fallback.sourceFingerprint, png()))
      .resolves.toMatchObject({ status: 'ready' });
    expect(fs.existsSync(previous)).toBe(false);
    expect(managedMediaRegistry.resolve(grant)).toEqual({ ok: false, reason: 'revoked-id' });
  });

  it('expires the oldest fallback token when the bounded token cache fills', async () => {
    setPlatform('linux');
    const derivatives = service();
    const results = [];
    for (let index = 0; index <= MAX_FALLBACK_TOKEN_COUNT; index += 1) {
      const result = await derivatives.ensure('asset');
      if (result.status !== 'needs-upload' || !result.generationToken || !result.sourceFingerprint) throw new Error('Expected fallback');
      results.push({ token: result.generationToken, fingerprint: result.sourceFingerprint });
    }
    const first = results[0]!;
    const last = results.at(-1)!;
    await expect(derivatives.uploadFallback('asset', first.token, first.fingerprint, png())).rejects.toThrow('token');
    await expect(derivatives.uploadFallback('asset', last.token, last.fingerprint, png())).resolves.toMatchObject({ status: 'ready' });
  });

  it('rejects fallback tokens if the source changes before or during decoding', async () => {
    setPlatform('linux');
    const derivatives = service();
    const result = await derivatives.ensure('asset');
    if (result.status !== 'needs-upload' || !result.generationToken || !result.sourceFingerprint) throw new Error('Expected fallback');
    fs.appendFileSync(source, 'changed');
    await expect(derivatives.uploadFallback('asset', result.generationToken, result.sourceFingerprint, png()))
      .rejects.toThrow('fingerprint');
    const fresh = await derivatives.ensure('asset');
    if (fresh.status !== 'needs-upload' || !fresh.generationToken || !fresh.sourceFingerprint) throw new Error('Expected fallback');
    native.createFromBuffer.mockImplementationOnce(() => ({
      ...image(),
      resize: () => {
        fs.appendFileSync(source, 'changed again');
        return { toPNG: () => png() };
      },
    }));
    await expect(derivatives.uploadFallback('asset', fresh.generationToken, fresh.sourceFingerprint, png()))
      .rejects.toThrow('fingerprint');
    fs.rmSync(source);
    await expect(derivatives.uploadFallback('asset', fresh.generationToken, fresh.sourceFingerprint, png()))
      .resolves.toEqual({ assetId: 'asset', status: 'missing' });
  });
});
