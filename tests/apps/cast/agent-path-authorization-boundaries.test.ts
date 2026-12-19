import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PathAuthorizer, sniffMediaType } from '../../../apps/cast/main/agent/path-authorization';

const metadata = vi.hoisted(() => ({ parseFile: vi.fn() }));
vi.mock('music-metadata', () => metadata);

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cast-agent-path-'));
  metadata.parseFile.mockReset();
});
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });

async function file(name: string, content: Buffer | string) {
  const location = path.join(directory, name);
  await fs.writeFile(location, content);
  return location;
}

describe('agent path authorization boundaries', () => {
  it('checks real paths, current grants, credential paths and file limits in order', async () => {
    const allowed = path.join(directory, 'allowed');
    const outside = path.join(directory, 'outside');
    const home = path.join(directory, 'home');
    await Promise.all([fs.mkdir(allowed), fs.mkdir(outside), fs.mkdir(path.join(home, '.ssh'), { recursive: true })]);
    const note = path.join(allowed, 'note.txt');
    const secret = path.join(home, '.ssh', 'key');
    await Promise.all([
      fs.writeFile(note, 'notes'), fs.writeFile(secret, 'private'),
      fs.writeFile(path.join(allowed, '.env'), 'secret'), fs.writeFile(path.join(allowed, '.hidden'), 'hidden'),
      fs.writeFile(path.join(outside, 'note.txt'), 'outside'),
    ]);
    const link = path.join(allowed, 'escape');
    await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    let roots = [path.join(directory, 'missing'), allowed, home];
    const authorizer = new PathAuthorizer(() => roots, { homeDir: home });
    const document = { purpose: 'document' } as const;
    await expect(authorizer.authorizeRead('relative.txt', document)).rejects.toMatchObject({ code: 'not-absolute' });
    await expect(authorizer.authorizeRead(path.join(allowed, 'missing'), document)).rejects.toMatchObject({ code: 'unreadable' });
    await expect(authorizer.authorizeRead(note, { ...document, maxBytes: 5 })).resolves.toMatchObject({
      path: await fs.realpath(note), size: 5, detectedType: null,
    });
    await expect(authorizer.authorizeRead(note, { ...document, maxBytes: 4 })).rejects.toMatchObject({ code: 'too-large' });
    await expect(authorizer.authorizeRead(allowed, document)).rejects.toMatchObject({ code: 'not-a-file' });
    await expect(authorizer.authorizeRead(path.join(link, 'note.txt'), document)).rejects.toMatchObject({ code: 'outside-allowed-roots' });
    await expect(authorizer.authorizeRead(secret, document)).rejects.toMatchObject({ code: 'system-path' });
    await expect(authorizer.authorizeRead(path.join(allowed, '.env'), document)).rejects.toMatchObject({ code: 'system-path' });
    await expect(authorizer.authorizeRead(path.join(allowed, '.hidden'), document)).rejects.toMatchObject({ code: 'hidden-path' });
    roots = [];
    await expect(authorizer.authorizeRead(note, document)).rejects.toMatchObject({ code: 'outside-allowed-roots' });
  });

  it.runIf(process.platform === 'win32')('resolves Windows folder grants to the same on-disk spelling as files', async () => {
    const root = path.join(directory, 'SharedDocs');
    await fs.mkdir(root);
    const note = await file(path.join('SharedDocs', 'note.txt'), 'notes');
    const alias = path.join(directory, 'shareddocs');
    const authorizer = new PathAuthorizer(() => [alias]);
    await expect(authorizer.authorizeRead(note, { purpose: 'document' })).resolves.toMatchObject({
      path: await fs.realpath(note),
    });
  });

  it('denies the configured Windows system root even when granted', async () => {
    const system = path.join(directory, 'system-root');
    await fs.mkdir(system);
    const protectedFile = path.join(system, 'protected.txt');
    await fs.writeFile(protectedFile, 'protected');
    vi.stubEnv('SystemRoot', await fs.realpath(system));
    try {
      const authorizer = new PathAuthorizer(() => [directory], {
        homeDir: path.join(directory, 'missing-home'), platform: 'win32',
      });
      await expect(authorizer.authorizeRead(protectedFile, { purpose: 'document' })).rejects.toMatchObject({ code: 'system-path' });
    } finally { vi.unstubAllEnvs(); }
  });

  it('reports an unreadable file if it disappears after resolution', async () => {
    const note = await file('note.txt', 'notes');
    const realpath = fs.realpath.bind(fs);
    const resolve = vi.spyOn(fs, 'realpath').mockImplementationOnce(async (target) => {
      const resolved = await realpath(target);
      await fs.unlink(note);
      return resolved;
    });
    try {
      const authorizer = new PathAuthorizer(() => [directory]);
      await expect(authorizer.authorizeRead(note, { purpose: 'document' })).rejects.toMatchObject({ code: 'unreadable' });
    } finally { resolve.mockRestore(); }
  });

  it('uses content rather than the declared extension and checks declared media type', async () => {
    const png = await file('misleading.txt', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const unknown = await file('fake.png', 'plain text');
    const authorizer = new PathAuthorizer(() => [directory]);
    await expect(authorizer.authorizeRead(png, { purpose: 'media', declaredType: 'image' }))
      .resolves.toMatchObject({ detectedType: 'image' });
    await expect(authorizer.authorizeRead(png, { purpose: 'media', declaredType: 'video' }))
      .rejects.toMatchObject({ code: 'type-mismatch' });
    await expect(authorizer.authorizeRead(unknown, { purpose: 'media' }))
      .rejects.toMatchObject({ code: 'unsupported-type' });
  });
});

describe('media signature inspection', () => {
  it.each([
    ['JPEG', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image'],
    ['GIF', Buffer.from('GIF89a'), 'image'],
    ['WebP', Buffer.from('RIFF1234WEBP'), 'image'],
    ['WAVE', Buffer.from('RIFF1234WAVE'), 'audio'],
    ['AIFF', Buffer.from('FORM1234AIFC'), 'audio'],
    ['MP3 frame', Buffer.from([0xff, 0xfb, 0x11]), 'audio'],
    ['UTF-16 BOM', Buffer.from([0xff, 0xfe, 0x61, 0]), null],
    ['short MPEG header', Buffer.from([0xff]), null],
    ['unknown RIFF type', Buffer.from('RIFF1234XXXX'), null],
    ['AVIF', Buffer.from('1234ftypavif'), 'image'],
    ['FLAC', Buffer.from('fLaC123'), 'audio'],
  ])('recognizes %s from its header', async (_name, bytes, kind) => {
    expect(await sniffMediaType(await file('input', bytes))).toBe(kind);
  });

  it('recognizes SVG roots after XML preambles and rejects malformed or foreign roots', async () => {
    const svg = '<?xml version="1.0"?> <!-- comment --> <!DOCTYPE svg [<!ENTITY x "a>b">]> <svg xmlns="http://www.w3.org/2000/svg" width="10"/>';
    expect(await sniffMediaType(await file('valid.svg', svg))).toBe('image');
    const prefixed = '<s:svg xmlns:s="http://www.w3.org/2000/svg"/>';
    expect(await sniffMediaType(await file('utf16.svg', Buffer.from('\ufeff' + prefixed, 'utf16le')))).toBe('image');
    for (const text of [
      '<html><svg/></html>',
      '<svg xmlns="https://example.test"/>',
      '<svg width="1" width="2"/>',
      '<!DOCTYPE svg [<!-- unterminated',
      '<s:svg xmlns:s="http://wrong.example"/>',
    ]) {
      expect(await sniffMediaType(await file('invalid.svg', text))).toBeNull();
    }
  });

  it.each([
    ['unfinished comment', '<!-- unfinished'],
    ['invalid processing instruction', '<?!broken?><svg/>'],
    ['unfinished processing instruction', '<?xml version="1.0"'],
    ['duplicate doctype', '<!DOCTYPE svg><!DOCTYPE svg><svg/>'],
    ['invalid doctype', '<!DOCTYPE><svg/>'],
    ['mismatched doctype', '<!DOCTYPE html><svg/>'],
    ['unbalanced doctype subset', '<!DOCTYPE svg ]><svg/>'],
    ['unfinished doctype', '<!DOCTYPE svg'],
    ['unquoted attribute', '<svg width=10/>'],
    ['missing attribute equals', '<svg width "10"/>'],
    ['embedded tag in attribute', '<svg width="<bad>"/>'],
    ['missing attribute quote', '<svg width="10/>'],
    ['missing attribute separator', '<svg width="1"height="2"/>'],
    ['unfinished root', '<svg width="10"'],
    ['preamble without a root', '<!-- complete -->'],
  ])('rejects a malformed SVG with %s', async (_description, text) => {
    expect(await sniffMediaType(await file('malformed.svg', text))).toBeNull();
  });

  it('rejects empty files and accepts XML without a namespace when the root is SVG', async () => {
    expect(await sniffMediaType(await file('empty', ''))).toBeNull();
    expect(await sniffMediaType(await file('plain.svg', '<svg width="10"/>'))).toBe('image');
    expect(await sniffMediaType(await file('comment.svg', '<!DOCTYPE svg [<!-- comment --> <!ENTITY x "a>b">]><svg/>'))).toBe('image');
  });

  it('checks actual tracks for container formats and tolerates invalid metadata', async () => {
    const mp4 = await file('track.mp4', Buffer.from('1234ftypisom'));
    const ogg = await file('track.ogg', Buffer.from('OggS12345678'));
    metadata.parseFile.mockResolvedValueOnce({ format: { hasVideo: false, hasAudio: true, trackInfo: [{ type: 2 }] } });
    expect(await sniffMediaType(mp4)).toBe('audio');
    metadata.parseFile.mockResolvedValueOnce({ format: { hasVideo: true, hasAudio: true } });
    expect(await sniffMediaType(ogg)).toBe('video');
    const m4a = await file('track.m4a', Buffer.from('1234ftypM4A '));
    metadata.parseFile.mockResolvedValueOnce({ format: { hasVideo: false, hasAudio: true, trackInfo: [{ type: 2 }] } });
    expect(await sniffMediaType(m4a)).toBe('audio');
    metadata.parseFile.mockRejectedValueOnce(new Error('bad container'));
    expect(await sniffMediaType(mp4)).toBeNull();
    metadata.parseFile.mockResolvedValueOnce({ format: { hasVideo: false, hasAudio: true, trackInfo: [] } });
    expect(await sniffMediaType(mp4)).toBeNull();
  });
});
