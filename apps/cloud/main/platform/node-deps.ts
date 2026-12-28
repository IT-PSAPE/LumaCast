// The one place platform adapters' injected side effects are real. Every
// adapter (darwin/win32/linux) is written against the `ExecFn`/`PlatformFs`
// interfaces in ./adapter and takes them as constructor deps precisely so
// this is the only file allowed to import Node builtins that touch the
// filesystem or spawn processes — the adapters stay pure over whatever the
// tests inject.
import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import { access, chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import type { HostPlatform } from '@lumacast/suite';
import type { ExecFn, ExecResult, PlatformAdapterDeps, PlatformEnv, PlatformFs } from './adapter';

const SYSTEM_PROGRAMS: Record<HostPlatform, Readonly<Record<string, string>>> = {
  darwin: {
    codesign: '/usr/bin/codesign',
    ditto: '/usr/bin/ditto',
    hdiutil: '/usr/bin/hdiutil',
    mdfind: '/usr/bin/mdfind',
    open: '/usr/bin/open',
    osascript: '/usr/bin/osascript',
    pgrep: '/usr/bin/pgrep',
    spctl: '/usr/sbin/spctl',
  },
  linux: {
    'dpkg-deb': '/usr/bin/dpkg-deb',
    'dpkg-query': '/usr/bin/dpkg-query',
    pgrep: '/usr/bin/pgrep',
    pkexec: '/usr/bin/pkexec',
  },
  // Below %SystemRoot%\System32.
  win32: {
    icacls: 'icacls.exe',
    powershell: 'WindowsPowerShell\\v1.0\\powershell.exe',
    reg: 'reg.exe',
    taskkill: 'taskkill.exe',
    tasklist: 'tasklist.exe',
  },
};

/**
 * Where the system itself keeps a program the adapters name. Searching for the
 * name instead would run whatever comes first in the current folder (Windows)
 * or in PATH, and these programs decide whether a download can be trusted. A
 * name that is not listed is refused; a full path passes through.
 */
export function systemProgram(platform: HostPlatform, file: string, systemRoot = process.env.SystemRoot ?? 'C:\\Windows'): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (p.isAbsolute(file)) return file;
  const known = SYSTEM_PROGRAMS[platform][file];
  if (!known) throw new Error(`Refusing to search for the program "${file}"`);
  return platform === 'win32' ? path.win32.join(systemRoot, 'System32', known) : known;
}

/** A real `ExecFn` over `child_process.execFile`. Never spawns a shell. */
function createExecFn(platform: HostPlatform): ExecFn {
  return (file, args, options) =>
    new Promise<ExecResult>((resolve, reject) => {
      const child = execFile(
        systemProgram(platform, file),
        args as string[],
        {
          cwd: options?.cwd,
          timeout: options?.timeoutMs,
          // Installers/uninstallers and `ditto`/`hdiutil` output are small;
          // this just guards against a runaway process wedging the buffer.
          maxBuffer: 64 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error !== null && child.pid === undefined) {
            // The process never spawned (bad executable path, EACCES, …).
            // This is the only case ExecFn's contract rejects on.
            reject(error);
            return;
          }
          const exitCode = (error as (NodeJS.ErrnoException & { code?: unknown }) | null)?.code;
          const code = typeof exitCode === 'number' ? exitCode : (child.exitCode ?? (error ? -1 : 0));
          resolve({ code, stdout: stdout.toString(), stderr: stderr.toString() });
        },
      );

      const signal = options?.signal;
      if (signal !== undefined) {
        if (signal.aborted) {
          child.kill();
        } else {
          const onAbort = () => child.kill();
          signal.addEventListener('abort', onAbort, { once: true });
          child.once('exit', () => signal.removeEventListener('abort', onAbort));
        }
      }
    });
}

/** Spawns a detached, unwaited process (win32/linux "launch"). */
function createSpawnDetached(): (file: string, args: readonly string[]) => Promise<void> {
  return (file, args) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(file, args as string[], { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
}

/** A real `PlatformFs` over `node:fs/promises`. */
function createPlatformFs(trash: (path: string) => Promise<void>): PlatformFs {
  return {
    exists: async (path) => {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    isFile: async (path) => {
      try {
        return (await lstat(path)).isFile();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return false;
        throw error;
      }
    },
    realPath: (path) => realpath(path),
    readFile: (path) => readFile(path, 'utf8'),
    readDir: (path) => readdir(path),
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
