import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const HELD = new Set(['EPERM', 'EBUSY', 'EACCES']);
const TRIES = 10;
const RETRY_MS = 100;

/** Renames a file that was just written. On Windows a virus scanner may hold a new file for a moment. */
export async function renameHeld(from: string, to: string): Promise<void> {
  for (let tries = 1; ; tries += 1) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      if (tries === TRIES || !HELD.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await wait(RETRY_MS);
    }
  }
}
