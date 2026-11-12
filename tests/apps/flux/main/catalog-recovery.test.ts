import { describe, expect, it, vi } from 'vitest';
import { CatalogDamagedError } from '../../../../packages/photo-library/src/service';
import { CatalogRecoveryDeclined, openCatalogWithRecovery } from '../../../../apps/flux/main/catalog-recovery';

const service = (restoredFrom?: string, restoredBecause?: string) => ({ restoredFrom, restoredBecause }) as never;

describe('openCatalogWithRecovery', () => {
  it('returns the catalog without prompts when it loads cleanly', async () => {
    const deps = { open: vi.fn(async () => service()), confirmStartFresh: vi.fn(), notifyRestored: vi.fn() };
    await openCatalogWithRecovery('/c/catalog.json', deps);
    expect(deps.confirmStartFresh).not.toHaveBeenCalled();
    expect(deps.notifyRestored).not.toHaveBeenCalled();
  });

  it('tells the user when a backup was restored', async () => {
    const deps = { open: vi.fn(async () => service('/c/catalog.json.damaged-x')), confirmStartFresh: vi.fn(), notifyRestored: vi.fn() };
    await openCatalogWithRecovery('/c/catalog.json', deps);
    expect(deps.notifyRestored).toHaveBeenCalledWith('/c/catalog.json.damaged-x', 'damaged');
  });

  it('says so when the catalog file was missing and the backup was used', async () => {
    const deps = { open: vi.fn(async () => service('/c/catalog.json.bak', 'missing')), confirmStartFresh: vi.fn(), notifyRestored: vi.fn() };
    await openCatalogWithRecovery('/c/catalog.json', deps);
    expect(deps.notifyRestored).toHaveBeenCalledWith('/c/catalog.json.bak', 'missing');
  });

  it('starts fresh when the catalog is damaged and the user agrees', async () => {
    const fresh = service();
    const deps = {
      open: vi.fn(async () => { throw new CatalogDamagedError('bad', '/c/catalog.json'); }),
      startFresh: vi.fn(async () => fresh),
      confirmStartFresh: vi.fn(async () => true),
      notifyRestored: vi.fn(),
    };
    expect(await openCatalogWithRecovery('/c/catalog.json', deps)).toBe(fresh);
    expect(deps.startFresh).toHaveBeenCalledWith('/c/catalog.json');
  });

  it('leaves the damaged catalog untouched when the user declines', async () => {
    const deps = {
      open: vi.fn(async () => { throw new CatalogDamagedError('bad', '/c/catalog.json'); }),
      startFresh: vi.fn(),
      confirmStartFresh: vi.fn(async () => false),
      notifyRestored: vi.fn(),
    };
    await expect(openCatalogWithRecovery('/c/catalog.json', deps)).rejects.toBeInstanceOf(CatalogRecoveryDeclined);
    expect(deps.startFresh).not.toHaveBeenCalled();
  });

  it('rethrows unrelated failures', async () => {
    const deps = { open: vi.fn(async () => { throw new Error('EACCES'); }), confirmStartFresh: vi.fn(), notifyRestored: vi.fn() };
    await expect(openCatalogWithRecovery('/c/catalog.json', deps)).rejects.toThrow('EACCES');
    expect(deps.confirmStartFresh).not.toHaveBeenCalled();
  });
});
