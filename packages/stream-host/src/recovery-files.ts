import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RecoveryFile } from '@lumacast/stream-model';
import { publishRecordingFileWithoutReplacing } from './recording-finalizer';

/** Hidden files a failed recording leaves behind (see `RecordingStore.finish`). */
export const RECOVERY_FILE_PATTERN = /^\.lumastream-recovery-(video|track-[1-6])-[0-9a-f-]{36}\.webm$/i;

function assertRecoveryName(name: unknown): string {
  if (typeof name !== 'string' || name.length > 128 || !RECOVERY_FILE_PATTERN.test(name)) throw new Error('This is not a recovery file.');
  return name;
}

export async function listRecoveryFiles(directory: string): Promise<RecoveryFile[]> {
  let names: string[];
  try { names = await readdir(directory); } catch { return []; }
  const files: RecoveryFile[] = [];
  for (const name of names.filter((entry) => RECOVERY_FILE_PATTERN.test(entry))) {
    try {
      const details = await stat(path.join(directory, name));
      if (details.isFile()) files.push({ name, sizeBytes: details.size, modifiedAt: details.mtimeMs });
    } catch { /* The file vanished between readdir and stat. */ }
  }
  return files.sort((left, right) => right.modifiedAt - left.modifiedAt);
}

function recoveredBaseName(name: string, modifiedAt: number): string {
  const label = RECOVERY_FILE_PATTERN.exec(name)![1]!.replace('-', ' ');
  const stamp = new Date(modifiedAt).toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
  return `Recovered recording (${label}) ${stamp}`;
}

/** Makes a recovery file visible (no leading dot) without replacing anything; returns the new file name. */
export async function recoverRecoveryFile(directory: string, nameValue: unknown): Promise<string> {
  const name = assertRecoveryName(nameValue);
  const source = path.join(directory, name);
  const details = await stat(source);
  const base = recoveredBaseName(name, details.mtimeMs);
  for (let suffix = 1; suffix <= 1000; suffix += 1) {
    const target = `${base}${suffix === 1 ? '' : ` (${suffix})`}.webm`;
    try {
      await publishRecordingFileWithoutReplacing(source, path.join(directory, target));
      return target;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('Could not generate a unique name for the recovered file.');
}

export async function discardRecoveryFile(directory: string, nameValue: unknown): Promise<void> {
  await rm(path.join(directory, assertRecoveryName(nameValue)), { force: true });
}
