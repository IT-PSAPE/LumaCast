// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FORMATS, appTableDrift, listPackages, main, renderTable } from '../../tool/sync-tsconfig-paths.mjs';

const ROOT = path.resolve(__dirname, '../..');

describe('@lumacast path tables', () => {
  it('are generated from packages/ and currently in sync', () => {
    expect(main(['--check'])).toBe(0);
    expect(listPackages()).toContain('persistence-sqlite');
    expect(listPackages()).not.toContain('ndi-native');
  });

  it('renders every package between the markers and leaves the rest of the file alone', () => {
    const source = ['{', '  "paths": {', '    "@renderer/*": ["x"],', '    // @generated-start lumacast-paths', '    "stale": ["y"]', '    // @generated-end lumacast-paths', '  }', '}'].join('\n');
    const rendered = renderTable(source, FORMATS.json, ['a', 'b'])!;
    expect(rendered).toContain('"@lumacast/a": ["packages/a/src/index.ts"],\n    "@lumacast/b": ["packages/b/src/index.ts"]\n    // @generated-end');
    expect(rendered).not.toContain('stale');
    expect(rendered).toContain('"@renderer/*": ["x"],');
    expect(renderTable('no markers', FORMATS.json, ['a'])).toBeNull();
  });

  it('detects a package missing from a hand-kept app table', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paths-'));
    try {
      fs.mkdirSync(path.join(root, 'apps/one'), { recursive: true });
      fs.mkdirSync(path.join(root, 'apps/two'), { recursive: true });
      fs.writeFileSync(path.join(root, 'apps/one/tsconfig.json'), '{ "paths": { "@lumacast/a": ["x"] } }');
      fs.writeFileSync(path.join(root, 'apps/two/tsconfig.json'), '{ "paths": {} }');
      expect(appTableDrift(root, ['a', 'b'])).toEqual([{ file: path.join('apps', 'one', 'tsconfig.json'), missing: ['b'], extra: [] }]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the checked-in files free of the retired desktop/constants alias', () => {
    for (const file of ['tsconfig.base.json', 'tsconfig.json', 'vitest.config.ts']) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).not.toContain('desktop/constants');
    }
  });
});
