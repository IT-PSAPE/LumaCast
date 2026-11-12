// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { findRootViolations, main } from '../../tool/check-repo-root.mjs';

describe('repository root guard', () => {
  it('allows tool configuration and documentation at the root', () => {
    expect(findRootViolations([
      'README.md', 'package.json', 'tsconfig.json', 'eslint.config.mjs', 'vitest.config.ts', 'vitest.setup.ts',
      'playwright.config.ts', 'playwright.webserver.cjs', '.gitignore', 'package-lock.json', 'AGENTS.md',
    ])).toEqual([]);
  });

  it('flags source, scripts and media tracked at the root but not nested files', () => {
    expect(findRootViolations([
      'scratch.ts', 'capture.mov', 'frame.png', 'probe.py', 'patch.mjs', 'apps/cast/main/index.ts', 'tests/a.ts', 'README.md',
    ])).toEqual(['scratch.ts', 'capture.mov', 'frame.png', 'probe.py', 'patch.mjs']);
  });

  it('passes on the real repository', () => {
    expect(main()).toBe(0);
  });
});
