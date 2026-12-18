import { test as base } from 'vitest';
import type { CastRepository } from '../../../../packages/persistence-sqlite/src/store';
import { createTestRepository } from '../../../../packages/persistence-sqlite/src/test-support';
import type { CreateTestRepositoryOptions } from '../../../../packages/persistence-sqlite/src/test-support';

/**
 * A vitest `it` that provides a fresh on-disk `repo` per test and closes and
 * removes it afterwards, even when the test throws. Use as
 * `const it = repositoryTest({ seed: false })` in place of the imported `it`.
 */
export function repositoryTest(options: CreateTestRepositoryOptions = {}) {
  return base.extend<{ repo: CastRepository }>({
    repo: async ({ onTestFinished }, use) => {
      const { repository, close, cleanup } = createTestRepository(options);
      onTestFinished(() => {
        close();
        cleanup();
      });
      await use(repository);
    },
  });
}
