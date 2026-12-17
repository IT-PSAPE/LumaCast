import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function fileMatchesSha256(filePath, expectedSha256) {
  if (!/^[a-f\d]{64}$/i.test(expectedSha256 ?? '')) return false;
  try {
    return await sha256File(filePath) === expectedSha256.toLowerCase();
  } catch {
    return false;
  }
}

/** Creates publishable staging beside the destination so promotion stays on one filesystem. */
export async function createStagingDirectory(destinationDirectory) {
  const parentDirectory = path.dirname(path.resolve(destinationDirectory));
  await mkdir(parentDirectory, { recursive: true });
  return mkdtemp(path.join(parentDirectory, `.${path.basename(destinationDirectory)}-staging-`));
}

export function previousDirectoryPath(destinationDirectory) {
  const destinationPath = path.resolve(destinationDirectory);
  return path.join(path.dirname(destinationPath), `.${path.basename(destinationPath)}-previous`);
}

/** Fails fast when another preparation owns this target; stale locks require explicit removal. */
export async function acquireStagingLock(destinationDirectory) {
  const destinationPath = path.resolve(destinationDirectory);
  const parentDirectory = path.dirname(destinationPath);
  await mkdir(parentDirectory, { recursive: true });
  const lockPath = path.join(parentDirectory, `.${path.basename(destinationPath)}-prepare.lock`);
  const token = randomUUID();
  const lockRecord = JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() });

  let lockHandle;
  try {
    lockHandle = await open(lockPath, 'wx', 0o600);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let owner = 'owner metadata is unavailable';
    try {
      const existing = JSON.parse(await readFile(lockPath, 'utf8'));
      if (Number.isInteger(existing.pid)) owner = `process ${existing.pid}${existing.startedAt ? ` (started ${existing.startedAt})` : ''}`;
    } catch { /* An interrupted lock creation is intentionally left for explicit recovery. */ }
    throw new Error(
      `Another Stream media-engine preparation may be active (${owner}). If it was interrupted, confirm no preparation process is running and remove ${lockPath}.`,
      { cause: error },
    );
  }

  try {
    await lockHandle.writeFile(lockRecord, 'utf8');
    await lockHandle.close();
  } catch (error) {
    await lockHandle.close().catch(() => undefined);
    throw new Error(
      `Could not initialize the Stream media-engine preparation lock at ${lockPath}; confirm no preparation process is running before removing it.`,
      { cause: error },
    );
  }

  return async () => {
    let currentRecord;
    try {
      currentRecord = JSON.parse(await readFile(lockPath, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    if (currentRecord.token !== token) throw new Error(`The Stream media-engine preparation lock changed unexpectedly: ${lockPath}`);
    await rm(lockPath, { force: true });
  };
}

/** Repairs interrupted promotion and removes only stale staging created for this target. Call under its lock. */
export async function recoverStagedDirectory(destinationDirectory) {
  const destinationPath = path.resolve(destinationDirectory);
  const parentDirectory = path.dirname(destinationPath);
  const backupPath = previousDirectoryPath(destinationPath);
  const exists = async (candidate) => {
    try {
      await lstat(candidate);
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  };

  const [destinationExists, backupExists] = await Promise.all([exists(destinationPath), exists(backupPath)]);
  if (backupExists && destinationExists) {
    await rm(backupPath, { recursive: true, force: true });
  } else if (backupExists) {
    await rename(backupPath, destinationPath);
  }

  let entries;
  try {
    entries = await readdir(parentDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  const stagingPrefix = `.${path.basename(destinationPath)}-staging-`;
  await Promise.all(entries
    .filter((entry) => entry.name.startsWith(stagingPrefix) && entry.isDirectory())
    .map((entry) => rm(path.join(parentDirectory, entry.name), { recursive: true, force: true })));
}

/** Promotes a staged directory while keeping the current destination recoverable until promotion succeeds. */
export async function publishStagedDirectory(stagingDirectory, destinationDirectory) {
  const stagingPath = path.resolve(stagingDirectory);
  const destinationPath = path.resolve(destinationDirectory);
  const parentDirectory = path.dirname(destinationPath);
  if (path.dirname(stagingPath) !== parentDirectory || stagingPath === destinationPath) {
    throw new Error('Media engine staging and destination must be sibling directories.');
  }

  const backupPath = previousDirectoryPath(destinationPath);
  try {
    await lstat(backupPath);
    throw new Error(`An unrecovered previous Stream media engine exists at ${backupPath}.`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  let destinationBackedUp = false;
  try {
    await rename(destinationPath, backupPath);
    destinationBackedUp = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  try {
    await rename(stagingPath, destinationPath);
  } catch (promotionError) {
    if (destinationBackedUp) {
      try {
        await rename(backupPath, destinationPath);
      } catch (rollbackError) {
        throw new AggregateError(
          [promotionError, rollbackError],
          `Media engine promotion failed and the previous directory could not be restored from ${backupPath}.`,
          { cause: rollbackError },
        );
      }
    }
    throw promotionError;
  }

  if (destinationBackedUp) {
    try {
      await rm(backupPath, { recursive: true, force: true });
    } catch (error) {
      console.warn(`Could not remove the previous Stream media engine at ${backupPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
