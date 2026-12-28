// Startup sweep of the downloads directory. Nothing is in flight when Cloud
// starts, so every `staging-*` directory (an interrupted extract) left behind
// by a previous run is garbage. Verified installers are kept for reuse on a
// retry, and an interrupted download so that it can continue, but only for a
// week: by then they are more likely to be wasted disk space.
import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { assertInside } from '../platform/safety';
import { isResumablePart } from './download';

const DAY_MS = 24 * 60 * 60 * 1000;
export const INSTALLER_MAX_AGE_MS = 7 * DAY_MS;

export interface SweepResult {
  removed: string[];
}

export async function sweepDownloads(
  downloadsDir: string,
  options: { now?: number; maxInstallerAgeMs?: number } = {},
): Promise<SweepResult> {
  const now = options.now ?? Date.now();
  const maxAge = options.maxInstallerAgeMs ?? INSTALLER_MAX_AGE_MS;
  const removed: string[] = [];

  const drop = async (target: string): Promise<void> => {
    assertInside(downloadsDir, target);
    if (target === downloadsDir) return;
    await rm(target, { recursive: true, force: true });
    removed.push(target);
  };

  let top: string[];
  try {
    top = await readdir(downloadsDir);
  } catch {
    return { removed };
  }

  for (const name of top) {
    const entryPath = path.join(downloadsDir, name);
    try {
      const info = await lstat(entryPath);
      if (info.isSymbolicLink()) {
        await drop(entryPath); // never follow a link out of the downloads dir
      } else if (info.isDirectory()) {
        if (name.startsWith('staging-')) {
          await drop(entryPath);
        } else {
          await sweepAppDir(entryPath, now, maxAge, drop);
        }
      } else if (isGarbagePart(name) || now - info.mtimeMs > maxAge) {
        await drop(entryPath);
      }
    } catch (error) {
      console.error('[download-sweep] could not sweep', entryPath, error);
    }
  }
  return { removed };
}

function isGarbagePart(name: string): boolean {
  return name.endsWith('.part') && !isResumablePart(name);
}

async function sweepAppDir(
  dir: string,
  now: number,
  maxAge: number,
  drop: (target: string) => Promise<void>,
): Promise<void> {
  for (const name of await readdir(dir)) {
    const entryPath = path.join(dir, name);
    try {
      const info = await lstat(entryPath);
      if (info.isSymbolicLink() || info.isDirectory() || isGarbagePart(name) || now - info.mtimeMs > maxAge) {
        await drop(entryPath);
      }
    } catch (error) {
      console.error('[download-sweep] could not sweep', entryPath, error);
    }
  }
}
