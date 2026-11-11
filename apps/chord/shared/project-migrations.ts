// Versioned project-file migrations. Each step is a pure `vN -> vN+1`
// function over the raw parsed JSON; `migrateProject` runs them in order until
// the current version, so the strict current-version schema only ever sees
// current-shaped data. Files from a newer build are rejected with a clear
// message rather than silently mangled.
import { PROJECT_FORMAT_VERSION } from './project';

type RawProject = Record<string, unknown>;

export class UnsupportedProjectVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedProjectVersionError';
  }
}

/** MIGRATIONS[n] upgrades a version-n document to version n+1. */
export const MIGRATIONS: Readonly<Record<number, (raw: RawProject) => RawProject>> = {
  // v1 -> v2: same shape; v2 only adds the option of project-relative media paths,
  // and v1 paths are all absolute, which v2 still reads as-is.
  1: (raw) => ({ ...raw, formatVersion: 2 }),
};

export function migrateProject(raw: RawProject): RawProject {
  const version = raw.formatVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new UnsupportedProjectVersionError(`Unsupported project version ${String(version)}`);
  }
  if (version > PROJECT_FORMAT_VERSION) {
    throw new UnsupportedProjectVersionError(
      `This project was saved by a newer version of LumaChord (format ${version}). Update LumaChord to open it.`,
    );
  }
  let current = raw;
  for (let v = version; v < PROJECT_FORMAT_VERSION; v += 1) {
    const step = MIGRATIONS[v];
    if (!step) throw new UnsupportedProjectVersionError(`Unsupported project version ${version}`);
    current = step(current);
  }
  return current;
}
