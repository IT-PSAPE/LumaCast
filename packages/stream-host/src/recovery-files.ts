import { randomBytes, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { uptime } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { RecordingTrackId, RecoveryFile } from '@lumacast/stream-model';
import { publishRecordingFileWithoutReplacing } from './recording-finalizer';

const PROCESS_START_MS = Math.trunc(performance.timeOrigin);

// Failed exports use the original recovery name. Live tracks add profile,
// process start, system uptime and PID. Older raw files have no owner
// and could still be in use by another app, so leave those untouched.
// Any Luma prefix matches, so recordings left by earlier versions can still be recovered.
export const RECOVERY_FILE_PATTERN = /^\.luma[a-z]+-recovery-(video|track-[1-6])-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:-([0-9a-f]{32})-([1-9]\d{0,14})-(\d{1,10})-([1-9]\d{0,9}))?\.webm$/i;

/** Only this local profile can interpret PIDs for tracks on a shared volume. */
export async function loadRecordingProfileId(dataDirectory?: string): Promise<string> {
  const id = randomBytes(16).toString('hex');
  if (!dataDirectory) return id;
  const file = path.join(dataDirectory, 'recording-owner');
  try {
    let details = await lstat(file).catch(() => null);
    if (!details) {
      // Publish a complete ID so concurrent stores cannot read a partial one.
      await mkdir(dataDirectory, { recursive: true });
      const pending = `${file}.${id}.tmp`;
      try {
        await writeFile(pending, id, { flag: 'wx', mode: 0o600, flush: true });
        // Never fall back to streaming a partial identity into the public name.
        await link(pending, file);
        return id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        details = await lstat(file);
      } finally {
        await rm(pending, { force: true }).catch(() => undefined);
      }
    }
    if (details.isFile() && details.size === 32) {
      const saved = await readFile(file, 'utf8');
      if (/^[0-9a-f]{32}$/.test(saved)) return saved;
    }
  } catch { /* Keep recording with an ephemeral ID if the profile is unavailable. */ }
  return id;
}

/** Keep ownership on the track itself until the writer explicitly releases it on failed finalization. */
export function recordingTrackName(track: RecordingTrackId, session?: { id: string; profileId: string }): string {
  const label = track === 0 ? 'video' : `track-${track}`;
  const id = session ? `${session.id}-${session.profileId}-${PROCESS_START_MS}-${Math.floor(uptime())}-${process.pid}` : randomUUID();
  return `.lumacast-recovery-${label}-${id}.webm`;
}

function ownerExited(match: RegExpExecArray, profileId: string): boolean {
  const [, , owner, started, recordedUptime, pidText] = match;
  if (!owner) return true;
  const pid = Number(pidText);
  if (owner !== profileId || pid > 0x7fffffff) return false;
  // All stores in this process share its time origin, even after module reloads.
  if (pid === process.pid) return Number(started) !== PROCESS_START_MS;
  try {
    process.kill(pid, 0);
    // A large drop in system uptime establishes a reboot. Otherwise we cannot
    // distinguish PID reuse from another app's paused capture or long export.
    return Number(recordedUptime) > uptime() + 60;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function inspectRecoveryFile(directory: string, name: unknown, profileId: string): Promise<RecoveryFile> {
  if (typeof name !== 'string' || name.length > 160) throw new Error('This is not a recovery file.');
  const match = RECOVERY_FILE_PATTERN.exec(name);
  if (!match) throw new Error('This is not a recovery file.');
  const details = await lstat(path.join(directory, name));
  if (!details.isFile() || details.size === 0 || details.nlink > 1 || !ownerExited(match, profileId)) {
    throw new Error('This is not a recovery file.');
  }
  return { name, sizeBytes: details.size, modifiedAt: details.mtimeMs };
}

export async function listRecoveryFiles(directory: string, profileId: string): Promise<RecoveryFile[]> {
  let names: string[];
  try { names = await readdir(directory); } catch { return []; }
  const files: RecoveryFile[] = [];
  for (const name of names.filter((entry) => RECOVERY_FILE_PATTERN.test(entry))) {
    try {
      files.push(await inspectRecoveryFile(directory, name, profileId));
    } catch { /* Skip active, missing or inaccessible files without blocking other recoveries. */ }
  }
  return files.sort((left, right) => right.modifiedAt - left.modifiedAt);
}

function recoveredBaseName(name: string, modifiedAt: number): string {
  const label = RECOVERY_FILE_PATTERN.exec(name)![1]!.replace('-', ' ');
  const stamp = new Date(modifiedAt).toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
  return `Recovered recording (${label}) ${stamp}`;
}

/** Makes a recovery file visible (no leading dot) without replacing anything; returns the new file name. */
export async function recoverRecoveryFile(directory: string, nameValue: unknown, profileId: string): Promise<string> {
  const { name, modifiedAt } = await inspectRecoveryFile(directory, nameValue, profileId);
  const source = path.join(directory, name);
  const base = recoveredBaseName(name, modifiedAt);
  for (let suffix = 1; suffix <= 1000; suffix += 1) {
    const target = `${base}${suffix === 1 ? '' : ` (${suffix})`}.webm`;
    try {
      await publishRecordingFileWithoutReplacing(source, path.join(directory, target));
      await rm(source, { force: true });
      return target;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('Could not generate a unique name for the recovered file.');
}

export async function discardRecoveryFile(directory: string, nameValue: unknown, profileId: string): Promise<void> {
  try {
    const { name } = await inspectRecoveryFile(directory, nameValue, profileId);
    await rm(path.join(directory, name), { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
