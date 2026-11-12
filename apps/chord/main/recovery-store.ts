// Crash recovery: the renderer periodically writes its dirty document here
// (one file per project id, so several windows or documents never overwrite
// each other) and clears it on a successful save, a discard, or a clean close.
// Whatever is still on disk at the next launch is work a crash or a power
// cut took from the user, and the shell offers to restore it.
//
// Files live in `<userData>/recovery/`. Every write goes through a
// tmp-file-then-rename (as project-io does), so a crash mid-write leaves the
// previous snapshot intact rather than a truncated one.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseProjectFile, serializeProject } from '../shared/project-schema';
import type { ProjectDocument } from '../shared/project';
import type { RecoveryEntry } from '../shared/desktop-api';

const RECOVERY_SUFFIX = '.recovery.json';
const RECOVERY_VERSION = 1;
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

interface RecoveryRecord {
  version: typeof RECOVERY_VERSION;
  id: string;
  savedAt: string;
  path: string | null;
  project: unknown;
}

/** A filename-safe key for a project id; ids that are not already safe are hashed. */
export function recoveryFileKey(projectId: string): string {
  return SAFE_ID.test(projectId) ? projectId : `h-${createHash('sha256').update(projectId).digest('hex').slice(0, 40)}`;
}

function isRecord(value: unknown): value is RecoveryRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.version === RECOVERY_VERSION
    && typeof record.id === 'string'
    && typeof record.savedAt === 'string'
    && (record.path === null || typeof record.path === 'string')
    && typeof record.project === 'object' && record.project !== null;
}

export class RecoveryStore {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly dir: string, private readonly now: () => string = () => new Date().toISOString()) {}

  // Writes, clears and reads share one queue so a clear can never be
  // overtaken by an older write of the same document.
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation, operation);
    this.pending = next.catch(() => {});
    return next;
  }

  private fileFor(projectId: string): string {
    return path.join(this.dir, `${recoveryFileKey(projectId)}${RECOVERY_SUFFIX}`);
  }

  write(document: ProjectDocument): Promise<void> {
    const record: RecoveryRecord = {
      version: RECOVERY_VERSION,
      id: document.project.id,
      savedAt: this.now(),
      path: document.path,
      project: JSON.parse(serializeProject(document.project)) as unknown,
    };
    return this.enqueue(async () => {
      await mkdir(this.dir, { recursive: true });
      const target = this.fileFor(document.project.id);
      const tmp = path.join(this.dir, `.${path.basename(target)}.tmp-${randomUUID()}`);
      await writeFile(tmp, JSON.stringify(record), 'utf8');
      try {
        await rename(tmp, target);
      } catch (error) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
    });
  }

  clear(projectId: string): Promise<void> {
    return this.enqueue(async () => {
      await unlink(this.fileFor(projectId)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    });
  }

  private async readRecord(file: string): Promise<RecoveryRecord | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Newest first. An unreadable or invalid file is deleted so it cannot be offered forever. */
  list(): Promise<RecoveryEntry[]> {
    return this.enqueue(async () => {
      let names: string[];
      try {
        names = await readdir(this.dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const entries: RecoveryEntry[] = [];
      for (const name of names.filter((entry) => entry.endsWith(RECOVERY_SUFFIX) && !entry.startsWith('.'))) {
        const file = path.join(this.dir, name);
        const record = await this.readRecord(file);
        const title = record ? titleOf(record.project) : null;
        if (!record || title === null) {
          await unlink(file).catch(() => {});
          continue;
        }
        entries.push({ id: record.id, title, path: record.path, savedAt: record.savedAt });
      }
      return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    });
  }

  /** The recovered document, validated like a file read off disk; null when missing or invalid (and then removed). */
  read(projectId: string): Promise<ProjectDocument | null> {
    return this.enqueue(async () => {
      const file = this.fileFor(projectId);
      const record = await this.readRecord(file);
      if (!record) return null;
      try {
        const project = parseProjectFile(JSON.stringify(record.project));
        return { project, path: record.path };
      } catch {
        await unlink(file).catch(() => {});
        return null;
      }
    });
  }
}

function titleOf(project: unknown): string | null {
  const title = (project as { title?: unknown }).title;
  return typeof title === 'string' ? title : null;
}
