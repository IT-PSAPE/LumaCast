import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrateProject } from '../../../../apps/chord/shared/project-migrations';
import { PROJECT_FORMAT_VERSION } from '../../../../apps/chord/shared/project';

describe('migrateProject', () => {
  it('has a step for every version below the current one', () => {
    for (let v = 1; v < PROJECT_FORMAT_VERSION; v += 1) expect(MIGRATIONS[v]).toBeTypeOf('function');
  });

  it('upgrades v1 to the current version without mutating the input', () => {
    const raw = { formatVersion: 1, title: 'x' };
    const out = migrateProject(raw);
    expect(out).toEqual({ formatVersion: PROJECT_FORMAT_VERSION, title: 'x' });
    expect(raw.formatVersion).toBe(1);
  });

  it('passes a current-version document through unchanged', () => {
    const raw = { formatVersion: PROJECT_FORMAT_VERSION };
    expect(migrateProject(raw)).toBe(raw);
  });

  it('rejects future, zero, fractional and non-numeric versions', () => {
    expect(() => migrateProject({ formatVersion: PROJECT_FORMAT_VERSION + 1 })).toThrow(/newer version/);
    expect(() => migrateProject({ formatVersion: 0 })).toThrow('Unsupported project version 0');
    expect(() => migrateProject({ formatVersion: 1.5 })).toThrow('Unsupported');
    expect(() => migrateProject({ formatVersion: 'a' })).toThrow('Unsupported');
  });
});
