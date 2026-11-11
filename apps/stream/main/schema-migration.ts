import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';

/** A pure step that upgrades a document from version N to N + 1. */
export type MigrationStep = (document: Record<string, unknown>) => Record<string, unknown>;

export interface MigrationSet {
  /** Human label used in errors, for example "scene collection". */
  label: string;
  /** Newest version this build reads and writes. */
  currentVersion: number;
  /** `steps[n]` upgrades version n to n + 1. */
  steps: Readonly<Record<number, MigrationStep>>;
}

export interface MigrationResult {
  document: Record<string, unknown>;
  fromVersion: number;
  migrated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function migrateDocument(value: unknown, set: MigrationSet): MigrationResult {
  if (!isRecord(value) || typeof value.version !== 'number' || !Number.isInteger(value.version) || value.version < 1) {
    throw new Error(`This ${set.label} file is not in a supported format.`);
  }
  const fromVersion = value.version;
  if (fromVersion > set.currentVersion) {
    throw new Error(`This ${set.label} was saved by a newer version of LumaStream (format ${fromVersion}). Update LumaStream to open it.`);
  }
  let document = value;
  for (let version = fromVersion; version < set.currentVersion; version += 1) {
    const step = set.steps[version];
    if (!step) throw new Error(`This ${set.label} (format ${fromVersion}) cannot be upgraded by this version of LumaStream.`);
    document = { ...step(document), version: version + 1 };
  }
  return { document, fromVersion, migrated: fromVersion !== set.currentVersion };
}

/**
 * Copies `filePath` to `<filePath>.v<fromVersion>.bak` before it is rewritten
 * in a newer format. An existing backup of that version is kept, so the first
 * pre-migration copy is never overwritten.
 */
export async function backupBeforeRewrite(filePath: string, fromVersion: number): Promise<string> {
  const backupPath = `${filePath}.v${fromVersion}.bak`;
  try {
    await copyFile(filePath, backupPath, constants.COPYFILE_EXCL);
  } catch (error) {
    if (!isRecord(error) || error.code !== 'EEXIST') throw error;
  }
  return backupPath;
}
