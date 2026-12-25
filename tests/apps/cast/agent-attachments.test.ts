import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentAttachmentStore } from '../../../packages/agent-host/src/attachment-store';
import { createPathGrantRegistry } from '../../../apps/cast/main/path-grants';

let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-agent-attachments-')); });
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

function file(name: string, content: string | Buffer = 'Text'): string {
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

describe('attached files', () => {
  it('reads what it can and says what is wrong with the rest', async () => {
    const store = new AgentAttachmentStore('LumaCast');
    const result = await store.attach([
      file('song.txt', 'Amazing grace'), file('photo.png'), file('empty.md', ' \n '), file('broken.pdf', 'not a pdf'), path.join(directory, 'gone.txt'),
    ]);
    expect(result.attachments).toEqual([{ id: expect.any(String), name: 'song.txt' }]);
    expect(result.failed).toEqual([
      { name: 'photo.png', message: expect.stringContaining('can’t read this type of file') },
      { name: 'empty.md', message: expect.stringContaining('no text') },
      { name: 'broken.pdf', message: expect.stringContaining('damaged') },
      { name: 'gone.txt', message: expect.stringContaining('still exists') },
    ]);
    const { id } = result.attachments[0]!;
    expect(store.get([id])).toEqual([{ type: 'attachment', name: 'song.txt', text: 'Amazing grace', truncated: false }]);
    store.discard([id]);
    expect(() => store.get([id])).toThrow('attach it again');
  });

  it('holds a limited number, dropping the oldest', async () => {
    const store = new AgentAttachmentStore('LumaCast');
    const paths = Array.from({ length: 11 }, (_, index) => file(`${index}.txt`));
    const first = await store.attach(paths);
    expect(first.attachments).toHaveLength(10);
    expect(first.failed).toEqual([{ name: '10.txt', message: 'Attach up to 10 files at a time.' }]);
    await store.attach(paths.slice(0, 10));
    const last = await store.attach(paths.slice(0, 1));
    expect(() => store.get([first.attachments[0]!.id])).toThrow();
    expect(store.get([first.attachments[1]!.id, last.attachments[0]!.id])).toHaveLength(2);
  });

  it('may be read only where the person dropped them', () => {
    const grants = createPathGrantRegistry();
    const dropped = path.join(directory, 'dropped.txt');
    expect(() => grants.assertGranted('agent-attachment', dropped)).toThrow('not chosen');
    grants.grant('replacement-media', dropped);
    expect(grants.isGranted('agent-attachment', dropped)).toBe(false);
    grants.grantDropped(dropped);
    expect(() => grants.assertGranted('agent-attachment', dropped)).not.toThrow();
  });
});
