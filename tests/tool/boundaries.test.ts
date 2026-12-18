import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { check } from '../../tool/check_electron_architecture.mjs';

function withProject(run: (rootDir: string, writeSource: (file: string, source: string) => void) => void) {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'recast-boundaries-'));
  function writeSource(file: string, source: string) {
    const target = path.join(rootDir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
  }
  try {
    run(rootDir, writeSource);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
}

describe('architecture boundaries', () => {
  it('allows renderer contracts and rejects Node imports', () => {
    withProject((rootDir, writeSource) => {
      writeSource('apps/cast/shared/contract.ts', 'export type Message = string;');
      writeSource('apps/cast/renderer/App.tsx', "import type { Message } from '../shared/contract';");
      expect(check({ rootDir }).ok).toBe(true);

      writeSource('apps/cast/renderer/App.tsx', "import { readFile } from 'node:fs';");
      const result = check({ rootDir });
      expect(result.ok).toBe(false);
      expect(result.violations).toMatchObject([
        { rule: 'renderer-isolation', from: 'apps/cast/renderer/App.tsx', to: 'node:fs' },
      ]);
    });
  });

  it('rejects imports between apps while allowing local imports', () => {
    withProject((rootDir, writeSource) => {
      writeSource('apps/cast/main/helper.ts', 'export const value = 1;');
      writeSource('apps/cloud/main/helper.ts', 'export const value = 2;');
      writeSource('apps/cast/main/index.ts', "import { value } from './helper';");
      expect(check({ rootDir }).ok).toBe(true);

      writeSource('apps/cast/main/index.ts', "import { value } from '../../cloud/main/helper';");
      const result = check({ rootDir });
      expect(result.ok).toBe(false);
      expect(result.violations).toMatchObject([
        { rule: 'app-isolation', from: 'apps/cast/main/index.ts', to: 'apps/cloud/main/helper.ts' },
      ]);
    });
  });
});
