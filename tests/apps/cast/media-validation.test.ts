import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMediaHandlers } from '../../../apps/cast/main/ipc/media';
import { createProjectHandlers } from '../../../apps/cast/main/ipc/project';
import type { IpcContext } from '../../../apps/cast/main/ipc/context';
import { validateMediaSourceKind } from '../../../apps/cast/main/media-validation';
import { detectMediaFileType, filterMediaFiles } from '../../../apps/cast/renderer/utils/slides';

vi.mock('electron', () => ({ nativeImage: {} }));
vi.mock('../../../apps/cast/main/ipc/rpc', () => ({
  defineHandlers: (handlers: unknown) => handlers,
  rpcContext: (operation: string, path = '') => ({ boundary: 'rpc', operation, path }),
}));
vi.mock('../../../apps/cast/main/media-derivatives', () => ({}));
vi.mock('../../../apps/cast/main/deck-bundle-archive', () => ({
  readDeckBundleArchive: vi.fn(async () => ({ items: [], themes: [] })),
  writeDeckBundleArchive: vi.fn(),
}));

let directory: string;
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Small synthetic media generated for these tests. No encoder is needed at test time.
function mediaFixture(name: string): Buffer {
  return readFileSync(new URL(`./fixtures/media/${name}`, import.meta.url));
}
const mp4 = mediaFixture('video-only.mp4');
const mp3 = Buffer.from('ID3');

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'cast-media-validation-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function fixture(name: string, bytes: Buffer): Promise<string> {
  const file = path.join(directory, name);
  await writeFile(file, bytes);
  return file;
}

describe('Cast media selection', () => {
  it('filters mixed drops without treating unknown files as video', () => {
    const files = [
      new File([], 'slide.PDF', { type: 'application/pdf' }),
      new File([], 'photo.PNG'),
      new File([], 'clip.MOV', { type: 'video/quicktime' }),
      new File([], 'track.flac'),
      new File([], 'png'),
    ];
    expect(files.map(detectMediaFileType)).toEqual([null, 'image', 'video', 'audio', null]);
    expect(filterMediaFiles(files, 'video').map((file) => file.name)).toEqual(['clip.MOV']);
    expect(filterMediaFiles(files, 'image').map((file) => file.name)).toEqual(['photo.PNG']);
    expect(filterMediaFiles(files, 'audio').map((file) => file.name)).toEqual(['clip.MOV', 'track.flac']);
  });

  it('recognizes supported fallback extensions', () => {
    const formats = {
      image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic', 'heif'],
      video: ['mp4', 'mov', 'webm', 'm4v', 'ogv'],
      audio: ['mp3', 'wav', 'm4a', 'm4b', 'aac', 'ogg', 'flac', 'aiff', 'aif', 'opus'],
    } as const;
    for (const [kind, extensions] of Object.entries(formats)) {
      for (const extension of extensions) expect(detectMediaFileType({ name: `file.${extension}`, type: '' })).toBe(kind);
    }
  });
});

describe('Cast media content validation', () => {
  it('accepts supported image, video, and audio signatures', async () => {
    const samples = [
      ['image', 'image.png', png],
      ['image', 'image.jpg', Buffer.from([0xff, 0xd8, 0xff])],
      ['image', 'image.gif', Buffer.from('GIF89a')],
      ['image', 'image.webp', Buffer.from('RIFF0000WEBP')],
      ['image', 'image.svg', Buffer.from('<?xml version="1.0"?><svg/>')],
      ['image', 'image.avif', Buffer.from('\u0000\u0000\u0000\u0018ftypavif')],
      ['video', 'clip.mp4', mp4],
      ['video', 'clip.mov', mediaFixture('video-only.mov')],
      ['video', 'clip.webm', mediaFixture('video-only.webm')],
      ['audio', 'track.mp3', mp3],
      ['audio', 'track.wav', Buffer.from('RIFF0000WAVE')],
      ['audio', 'track.m4a', mediaFixture('audio-only.m4a')],
      ['audio', 'track.aiff', Buffer.from('FORM0000AIFF')],
      ['audio', 'track.flac', Buffer.from('fLaC')],
      ['audio', 'track.opus', mediaFixture('audio-only.opus')],
    ] as const;
    for (const [kind, name, bytes] of samples) {
      await expect(validateMediaSourceKind(await fixture(name, bytes), kind)).resolves.toBeUndefined();
    }
  });

  it('uses tracks to distinguish audio-only, video-only, and combined containers', async () => {
    const samples = [
      ['audio-isom.mp4', 'audio'], ['video-only.mp4', 'video'], ['audio-video.mp4', 'video'],
      ['audio-only.webm', 'audio'], ['video-only.webm', 'video'],
      ['audio-only.opus', 'audio'], ['video-only.ogv', 'video'],
    ] as const;
    for (const [name, kind] of samples) {
      const file = await fixture(name, mediaFixture(name));
      await expect(validateMediaSourceKind(file, kind)).resolves.toBeUndefined();
      await expect(validateMediaSourceKind(file, kind === 'audio' ? 'video' : 'audio'))
        .rejects.toThrow(`Expected ${kind === 'audio' ? 'video' : 'audio'} media`);
    }
    const empty = await fixture('empty.mp4', Buffer.from('\u0000\u0000\u0000\u0018ftypisom'));
    await expect(validateMediaSourceKind(empty, 'audio')).rejects.toThrow('Unsupported media file');
    await expect(validateMediaSourceKind(empty, 'video')).rejects.toThrow('Unsupported media file');
  });

  it('offers ambiguous containers to both audio and video pickers', () => {
    const files = [
      new File([], 'audio.mp4', { type: 'video/mp4' }),
      new File([], 'audio.webm', { type: 'video/webm' }),
      new File([], 'video.ogv', { type: 'video/ogg' }),
      new File([], 'track.mp3', { type: 'audio/mpeg' }),
      new File([], 'document.pdf', { type: 'application/pdf' }),
    ];
    expect(filterMediaFiles(files, 'audio').map((file) => file.name))
      .toEqual(['audio.mp4', 'audio.webm', 'video.ogv', 'track.mp3']);
    expect(filterMediaFiles(files, 'video').map((file) => file.name))
      .toEqual(['audio.mp4', 'audio.webm', 'video.ogv']);
  });

  it('recognizes SVG roots after XML preambles, comments, and doctypes', async () => {
    const documents = [
      '<!-- a comment before the root -->\n<svg xmlns="http://www.w3.org/2000/svg"/>',
      `<?xml version="1.0"?>\n<!--${'x'.repeat(4096)}-->\n<svg/>`,
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg/>',
      '<!DOCTYPE svg [<!ENTITY title "a > b"> <!-- ] > -->]>\n<?editor ready?>\n<svg/>',
      '<s:svg xmlns:s="http://www.w3.org/2000/svg"/>',
      '\ufeff<?xml version="1.0" encoding="UTF-16"?><svg/>',
    ];
    for (const [index, document] of documents.entries()) {
      const bytes = index === documents.length - 1 ? Buffer.from(document, 'utf16le') : Buffer.from(document);
      await expect(validateMediaSourceKind(await fixture(`image-${index}.svg`, bytes), 'image')).resolves.toBeUndefined();
    }
    const bigEndian = Buffer.from('\ufeff<?xml version="1.0" encoding="UTF-16"?><svg/>', 'utf16le').swap16();
    await expect(validateMediaSourceKind(await fixture('big-endian.svg', bigEndian), 'image')).resolves.toBeUndefined();
  });

  it('rejects HTML, SVG lookalikes, malformed preambles, and roots beyond the read limit', async () => {
    const documents = [
      '<html><body><svg/></body></html>',
      '<?xml version="1.0"?><html><svg/></html>',
      '<!DOCTYPE html><html><svg/></html>',
      '<!DOCTYPE html><svg/>',
      '<!-- <svg/> -->',
      '<svg-image/>',
      '<svg xmlns="http://www.w3.org/1999/xhtml"/>',
      '<s:svg xmlns:s="http://www.w3.org/1999/xhtml"/>',
      '<svg',
      '<!-- unclosed <svg/>',
      `<!--${'x'.repeat(65536)}--><svg/>`,
    ];
    for (const [index, document] of documents.entries()) {
      await expect(validateMediaSourceKind(await fixture(`invalid-${index}.svg`, Buffer.from(document)), 'image'))
        .rejects.toThrow('Unsupported media file');
    }
    const utf16Text = Buffer.from('\ufeff<html><svg/></html>', 'utf16le');
    await expect(validateMediaSourceKind(await fixture('html.svg', utf16Text), 'audio')).rejects.toThrow('Unsupported media file');
  });

  it('rejects unsupported, mislabeled, missing, and nonlocal sources', async () => {
    const pdf = await fixture('document.mp4', Buffer.from('%PDF-1.7'));
    const wrongKind = await fixture('photo.mp4', png);
    await expect(validateMediaSourceKind(pdf, 'video')).rejects.toThrow('Unsupported media file');
    await expect(validateMediaSourceKind(wrongKind, 'video')).rejects.toThrow('Expected video media');
    await expect(validateMediaSourceKind(path.join(directory, 'missing.png'), 'image')).rejects.toThrow('Could not read');
    await expect(validateMediaSourceKind('https://example.com/image.png', 'image')).rejects.toThrow('local media file');
  });

  it('checks declared kind and existing asset kind before adopting', async () => {
    const image = await fixture('image.png', png);
    const video = await fixture('clip.mp4', mp4);
    const audio = await fixture('track.mp3', mp3);
    const repo = {
      getMediaAsset: vi.fn(async (id: string) => id === 'image-id' ? { id, type: 'image' } : null),
      createMediaAsset: vi.fn(async () => ({ upserts: { mediaAssets: [] } })),
      updateMediaAssetSrc: vi.fn(async () => ({ upserts: {} })),
    };
    const adopt = vi.fn(async (src: string) => src);
    const withRepository = async <T, R>(original: T, operation: (value: T) => Promise<R>) => operation(original);
    const handlers = createMediaHandlers({ repo, mediaLibrary: { adopt, withRepository }, mediaDerivatives: { invalidate: vi.fn(), schedule: vi.fn() } } as unknown as IpcContext);
    await expect(handlers.createMediaAsset(undefined as never, { name: 'bad', type: 'video', src: image })).rejects.toThrow('Expected video media');
    await expect(handlers.updateMediaAssetSrc(undefined as never, 'image-id', video)).rejects.toThrow('Expected image media');
    await expect(handlers.updateMediaAssetSrc(undefined as never, 'missing', image)).rejects.toThrow('Media asset not found');
    expect(adopt).not.toHaveBeenCalled();
    expect(repo.createMediaAsset).not.toHaveBeenCalled();
    expect(repo.updateMediaAssetSrc).not.toHaveBeenCalled();
    await handlers.createMediaAsset(undefined as never, { name: 'track', type: 'audio', src: audio });
    await handlers.updateMediaAssetSrc(undefined as never, 'image-id', image);
    expect(adopt).toHaveBeenCalledTimes(2);
  });

  it('filters the replacement picker by kind and rejects wrong-kind bundle replacements before copying', async () => {
    const video = await fixture('clip.mp4', mp4);
    const adopt = vi.fn(async (src: string) => src);
    const showOpenDialogForEvent = vi.fn(async (_event: unknown, _options: unknown) => ({ canceled: false, filePaths: [video] }));
    const repo = {
      inspectImportBundle: vi.fn(async () => ({ connections: [{ key: 'media:old', kind: 'media', name: 'old', usedIn: [], mediaType: 'image' }] })),
      finalizeImportBundle: vi.fn(),
    };
    const handlers = createProjectHandlers({
      repo, mediaLibrary: { adopt, withRepository: async <T, R>(original: T, operation: (value: T) => Promise<R>) => operation(original) }, mediaDerivatives: {}, showOpenDialogForEvent,
      pathGrants: { assertGranted: vi.fn(), grant: vi.fn() },
    } as unknown as IpcContext);
    await handlers.chooseImportReplacementMediaPath(undefined as never, 'image');
    expect(showOpenDialogForEvent.mock.calls[0]?.[1]).toMatchObject({ filters: [{ name: 'Images' }] });
    await expect(handlers.finalizeImportBundle(undefined as never, '/bundle.cst', {
      decisions: [], connections: [{ key: 'media:old', replacementPath: video }],
    })).rejects.toThrow('Expected image media');
    expect(adopt).not.toHaveBeenCalled();
    expect(repo.finalizeImportBundle).not.toHaveBeenCalled();
  });

  it('validates every bundle replacement before adoption and accepts matching replacements', async () => {
    const image = await fixture('image.png', png);
    const video = await fixture('clip.mp4', mp4);
    const adopt = vi.fn(async (src: string) => `stored:${src}`);
    const repo = {
      inspectImportBundle: vi.fn(async () => ({ connections: [
        { key: 'media:image', kind: 'media', name: 'old-image', usedIn: [], mediaType: 'image' },
        { key: 'media:video', kind: 'media', name: 'old-video', usedIn: [], mediaType: 'video' },
        { key: 'media:untyped', kind: 'media', name: 'untyped', usedIn: [] },
        { key: 'overlay:o', kind: 'overlay', name: 'overlay', usedIn: [] },
      ] })),
      finalizeImportBundle: vi.fn(async () => ({ snapshot: { mediaAssets: [] }, pending: [] })),
    };
    const handlers = createProjectHandlers({
      repo,
      mediaLibrary: { adopt, withRepository: async <T, R>(original: T, operation: (value: T) => Promise<R>) => operation(original) },
      mediaDerivatives: { scheduleBatch: vi.fn(), unfinished: vi.fn(async () => []) },
      pathGrants: { assertGranted: vi.fn() },
    } as unknown as IpcContext);
    const finalize = (connections: Array<{ key: string; replacementPath: string }>) =>
      handlers.finalizeImportBundle(undefined as never, '/bundle.cst', { decisions: [], connections });
    await expect(finalize([
      { key: 'media:image', replacementPath: image },
      { key: 'media:video', replacementPath: image },
    ])).rejects.toThrow('Expected video media');
    await expect(finalize([{ key: 'media:untyped', replacementPath: video }])).rejects.toThrow('Nothing to replace for media:untyped');
    await expect(finalize([{ key: 'overlay:o', replacementPath: video }])).rejects.toThrow('Nothing to replace for overlay:o');
    await expect(finalize([{ key: 'media:gone', replacementPath: video }])).rejects.toThrow('Nothing to replace for media:gone');
    expect(adopt).not.toHaveBeenCalled();
    await finalize([
      { key: 'media:image', replacementPath: image },
      { key: 'media:video', replacementPath: video },
    ]);
    expect(repo.finalizeImportBundle).toHaveBeenCalledWith({ items: [], themes: [] }, {
      decisions: [],
      connections: [
        { key: 'media:image', replacementPath: `stored:${image}` },
        { key: 'media:video', replacementPath: `stored:${video}` },
      ],
    });
  });
});
