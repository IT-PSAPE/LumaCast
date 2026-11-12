// The replace journal (ADR-0137): one small JSON file in userData listing the
// app replacements currently in flight. An adapter writes an entry before it
// moves an installed app aside and removes it once the swap is committed or
// rolled back; anything still listed at startup was interrupted and is
// completed or rolled back by the adapter's `recover()`. Atomic writes
// (tmp + rename), serialized, corrupt file degrades to empty (the backup sweep
// still catches what the journal missed).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isSuiteAppId } from '@lumacast/suite';
import type { ReplaceJournal, ReplaceJournalEntry } from '../platform/adapter';

const entrySchema = z.object({
  id: z.string().min(1),
  app: z.string().min(1),
  targetPath: z.string().min(1),
  backupPath: z.string().min(1),
  startedAt: z.string(),
});
const fileSchema = z.object({ entries: z.array(entrySchema) });

export class ReplaceJournalStore implements ReplaceJournal {
  private writeTail: Promise<void> = Promise.resolve();

  private constructor(
    private readonly filePath: string,
    private entries: Map<string, ReplaceJournalEntry>,
  ) {}

  static async open(filePath: string): Promise<ReplaceJournalStore> {
    const entries = new Map<string, ReplaceJournalEntry>();
    try {
      const parsed = fileSchema.parse(JSON.parse(await readFile(filePath, 'utf8')));
      for (const entry of parsed.entries) {
        if (isSuiteAppId(entry.app)) entries.set(entry.id, { ...entry, app: entry.app });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('[replace-journal] unreadable journal, starting empty', error);
      }
      entries.clear();
    }
    return new ReplaceJournalStore(filePath, entries);
  }

  pending(): ReplaceJournalEntry[] {
    return [...this.entries.values()].map((entry) => ({ ...entry }));
  }

  begin(entry: ReplaceJournalEntry): Promise<void> {
    return this.mutate((entries) => entries.set(entry.id, { ...entry }));
  }

  end(id: string): Promise<void> {
    return this.mutate((entries) => (entries.delete(id) ? undefined : false));
  }

  private async mutate(apply: (entries: Map<string, ReplaceJournalEntry>) => unknown): Promise<void> {
    const run = this.writeTail.then(async () => {
      const next = new Map(this.entries);
      if (apply(next) === false) return;
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      await writeFile(tmp, JSON.stringify({ entries: [...next.values()] }, null, 2));
      await rename(tmp, this.filePath);
      this.entries = next;
    });
    this.writeTail = run.catch(() => {});
    await run;
  }
}
