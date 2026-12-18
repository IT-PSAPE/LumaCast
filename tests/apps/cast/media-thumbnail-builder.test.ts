import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildThumbnail, probeMetadata } from '../../../apps/cast/main/media-derivatives/thumbnail-builder';
import type { SourceDescriptor } from '../../../apps/cast/main/media-derivatives/types';
import { MAX_EMBEDDED_IMAGE_OUTPUT_BYTES } from '../../../apps/cast/main/media-derivatives/constants';

const mocks = vi.hoisted(() => ({
  parseFile: vi.fn(),
  createFromBuffer: vi.fn(),
  createThumbnailFromPath: vi.fn(),
}));
vi.mock('music-metadata', () => ({ parseFile: mocks.parseFile }));
vi.mock('electron', () => ({ nativeImage: mocks }));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
function setPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { ...platform, value });
}
function png() {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(640, 16);
  bytes.writeUInt32BE(480, 20);
  return bytes;
}
function descriptor(type: 'image' | 'audio' | 'video'): SourceDescriptor {
  return { asset: { type }, filePath: path.join(directory, 'file') } as SourceDescriptor;
}
let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-thumbnail-builder-'));
  fs.writeFileSync(path.join(directory, 'file'), png());
});
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.resetAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('thumbnail building and metadata', () => {
  it('probes image, audio and video metadata and handles absent tracks or parse failures', async () => {
    await expect(probeMetadata(descriptor('image'))).resolves.toEqual({ width: 640, height: 480, duration: null, codec: null });
    mocks.parseFile.mockResolvedValue({ format: { duration: 10, codec: 'container', trackInfo: [
      { codecName: 'AAC' }, { codecName: 'H264', video: { pixelWidth: 1920, pixelHeight: 1080 } },
    ] } });
    await expect(probeMetadata(descriptor('audio'))).resolves.toEqual({ width: null, height: null, duration: 10, codec: 'AAC' });
    await expect(probeMetadata(descriptor('video'))).resolves.toEqual({ width: 1920, height: 1080, duration: 10, codec: 'H264' });
    mocks.parseFile.mockResolvedValue({ format: { duration: Infinity, codec: 'container', trackInfo: [] } });
    await expect(probeMetadata(descriptor('video'))).resolves.toEqual({ width: null, height: null, duration: null, codec: 'container' });
    await expect(probeMetadata(descriptor('audio'))).resolves.toMatchObject({ codec: 'container', duration: null });
    mocks.parseFile.mockRejectedValue(new Error('bad metadata'));
    await expect(probeMetadata(descriptor('audio'))).resolves.toEqual({ width: null, height: null, duration: null, codec: null });
  });

  it('validates embedded artwork before decoding and bounds the resized output', async () => {
    const resize = vi.fn(() => ({ toPNG: () => png() }));
    mocks.createFromBuffer.mockReturnValue({ isEmpty: () => false, getSize: () => ({ width: 640, height: 480 }), resize });
    mocks.parseFile.mockResolvedValue({ common: { picture: [{ data: png() }] } });
    await expect(buildThumbnail(descriptor('audio'))).resolves.toEqual({ bytes: png(), extension: 'png' });
    expect(resize).toHaveBeenCalledWith({ width: 360, height: 270, quality: 'good' });
    mocks.parseFile.mockResolvedValue({ common: { picture: [{ data: Buffer.from('bad') }] } });
    await expect(buildThumbnail(descriptor('audio'))).resolves.toBeNull();
    expect(mocks.createFromBuffer).toHaveBeenCalledTimes(1);
    mocks.parseFile.mockResolvedValue({ common: {} });
    await expect(buildThumbnail(descriptor('audio'))).resolves.toBeNull();
    mocks.parseFile.mockResolvedValue({ common: { picture: [{ data: png() }] } });
    mocks.createFromBuffer.mockReturnValueOnce({ isEmpty: () => true });
    await expect(buildThumbnail(descriptor('audio'))).resolves.toBeNull();
    mocks.createFromBuffer.mockReturnValueOnce({
      isEmpty: () => false, getSize: () => ({ width: 0, height: 0 }),
      resize: () => ({ toPNG: () => Buffer.alloc(MAX_EMBEDDED_IMAGE_OUTPUT_BYTES + 1) }),
    });
    await expect(buildThumbnail(descriptor('audio'))).resolves.toBeNull();
    mocks.parseFile.mockRejectedValue(new Error('broken audio'));
    await expect(buildThumbnail(descriptor('audio'))).resolves.toBeNull();
  });

  it('uses native thumbnails on supported platforms and requests upload on failure or unsupported platforms', async () => {
    setPlatform('linux');
    await expect(buildThumbnail(descriptor('video'))).resolves.toBe('needs-upload');
    expect(mocks.createThumbnailFromPath).not.toHaveBeenCalled();
    setPlatform('win32');
    mocks.createThumbnailFromPath.mockResolvedValue({ isEmpty: () => false, toPNG: () => png() });
    await expect(buildThumbnail(descriptor('video'))).resolves.toEqual({ bytes: png(), extension: 'png' });
    expect(mocks.createThumbnailFromPath).toHaveBeenCalledWith(path.join(directory, 'file'), { width: 480, height: 270 });
    setPlatform('darwin');
    mocks.createThumbnailFromPath.mockResolvedValueOnce({ isEmpty: () => true }).mockRejectedValueOnce(new Error('native failure'));
    await expect(buildThumbnail(descriptor('image'))).resolves.toBe('needs-upload');
    await expect(buildThumbnail(descriptor('video'))).resolves.toBe('needs-upload');
  });
});
