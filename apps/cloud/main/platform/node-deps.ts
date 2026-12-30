// The one place platform adapters' injected side effects are real. Every
// adapter (darwin/win32/linux) is written against the `ExecFn`/`PlatformFs`
// interfaces in ./adapter and takes them as constructor deps precisely so
// only this file and @lumacast/installed-apps import Node builtins that touch
// the filesystem or spawn processes — the adapters stay pure over whatever the
// tests inject.
import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import { access, chmod, copyFile, mkdir, realpath, rename, rm } from 'node:fs/promises';
import { createExecFn, createInstalledAppsFs, createSpawnDetached } from '@lumacast/installed-apps';
import type { PlatformAdapterDeps, PlatformEnv, PlatformFs } from './adapter';

/** A real `PlatformFs` over `node:fs/promises`. */
function createPlatformFs(trash: (path: string) => Promise<void>): PlatformFs {
  return {
    ...createInstalledAppsFs(),
    realPath: (path) => realpath(path),
    mkdir: async (path) => {
      await mkdir(path, { recursive: true });
    },
    copyFile: (from, to) => copyFile(from, to),
    rename: (from, to) => rename(from, to),
    remove: (path) => rm(path, { recursive: true, force: true }),
    chmod: (path, mode) => chmod(path, mode),
    writable: async (path) => {
      try {
        await access(path, fsConstants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    // Wired by main to Electron's `shell.trashItem`, which this module — the
    // sole Node-builtin-with-side-effects seam — does not import itself.
    trash,
    sha512Base64: async (path) => {
      const hash = createHash('sha512');
      for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
      return hash.digest('base64');
    },
  };
}

export function createNodePlatformDeps(
  env: PlatformEnv,
  trash: (path: string) => Promise<void>,
): PlatformAdapterDeps {
  return {
    env,
    exec: createExecFn(env.platform),
    fs: createPlatformFs(trash),
    spawnDetached: createSpawnDetached(),
  };
}
