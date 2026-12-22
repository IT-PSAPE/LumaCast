import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PathAuthorizer } from '../../../apps/cast/main/agent/path-authorization';

describe('Cast agent file access', () => {
  it('allows files in scope and rejects sibling paths, symlink escapes and credentials', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cast-permissions-'));
    try {
      const allowed = path.join(directory, 'docs');
      const sibling = path.join(directory, 'documents');
      await mkdir(allowed);
      await mkdir(sibling);
      const inside = path.join(allowed, 'notes.txt');
      const outside = path.join(sibling, 'private.txt');
      const credential = path.join(allowed, '.env');
      const link = path.join(allowed, 'linked');
      await Promise.all([writeFile(inside, 'notes'), writeFile(outside, 'private'), writeFile(credential, 'secret')]);
      await symlink(sibling, link, process.platform === 'win32' ? 'junction' : 'dir');
      const authorizer = new PathAuthorizer(() => [allowed]);
      const options = { purpose: 'document' } as const;
      await expect(authorizer.authorizeRead(inside, options)).resolves.toMatchObject({ path: await realpath(inside), size: 5 });
      for (const file of [outside, path.join(link, 'private.txt')]) {
        await expect(authorizer.authorizeRead(file, options)).rejects.toMatchObject({ code: 'outside-allowed-roots' });
      }
      await expect(authorizer.authorizeRead(credential, options)).rejects.toMatchObject({ code: 'system-path' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
