// The real programs and files behind the discovery code, which takes them as
// `InstalledAppsDeps` so that tests can stand in for any computer.
import { execFile, spawn } from 'node:child_process';
import { access, lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { HostArch, HostPlatform, InstalledApp } from '@lumacast/suite';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a program without a shell. Rejects only when the program cannot start. */
export type ExecFn = (
  file: string,
  args: readonly string[],
  options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal },
) => Promise<ExecResult>;

export interface InstalledAppsEnv {
  platform: HostPlatform;
  arch: HostArch;
  homeDir: string;
  /** `app.getPath('appData')`, the parent of every app's user-data dir. */
  appDataDir: string;
}

export interface InstalledAppsFs {
  exists: (path: string) => Promise<boolean>;
  /** True only for a regular file (not a directory or a symlink). */
  isFile: (path: string) => Promise<boolean>;
  readFile: (path: string) => Promise<string>;
  readDir: (path: string) => Promise<string[]>;
}

export interface InstalledAppsDeps {
  env: InstalledAppsEnv;
  exec: ExecFn;
  fs: InstalledAppsFs;
  /** Where Cloud installed apps on macOS, looked at first. */
  records?: { get: (app: InstalledApp['app'], scope: InstalledApp['scope']) => InstalledApp | undefined };
  /** Starts a program without waiting for it to end. Used on win32/linux; `open` does it on macOS. */
  spawnDetached?: (file: string, args: readonly string[]) => Promise<void>;
}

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
export function createExecFn(platform: HostPlatform): ExecFn {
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

/** Starts a program that keeps running when this app quits (win32/linux "launch"). Settles once it has started. */
export function createSpawnDetached(): (file: string, args: readonly string[]) => Promise<void> {
  return (file, args) =>
    new Promise<void>((resolve, reject) => {
      // In its own folder and without what belongs to this app: an AppImage that sees another's APPIMAGE takes itself for that one.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(APPIMAGE|APPDIR|ARGV0|OWD|ELECTRON_.*)$/.test(name)));
      const child = spawn(file, args as string[], { cwd: path.dirname(file), detached: true, env, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
}

export function createInstalledAppsFs(): InstalledAppsFs {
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
    readFile: (path) => readFile(path, 'utf8'),
    readDir: (path) => readdir(path),
  };
}
