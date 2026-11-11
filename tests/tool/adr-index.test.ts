// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { duplicateNumbers, main, readAdrs, renderIndex } from '../../tool/adr-index.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('ADR index', () => {
  it('has unique ADR numbers', () => {
    expect(duplicateNumbers(readAdrs(path.join(ROOT, 'docs/adr')))).toEqual([]);
  });

  it('keeps docs/adr/README.md current', () => {
    const adrs = readAdrs(path.join(ROOT, 'docs/adr'));
    expect(fs.readFileSync(path.join(ROOT, 'docs/adr/README.md'), 'utf8')).toBe(renderIndex(adrs));
  });

  it('writes, checks, and rejects duplicates in a scratch tree', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-index-'));
    try {
      const dir = path.join(root, 'docs', 'adr');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '0001-first.md'), '# ADR-0001: First | pipe\n\n## Status\n\nAccepted; superseded by ADR-0002.\n');
      fs.writeFileSync(path.join(dir, '0002-second.md'), '# Second\n\nNo status section.\n');
      expect(main(['--check'], root)).toBe(1);
      expect(main([], root)).toBe(0);
      expect(main(['--check'], root)).toBe(0);
      const index = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
      expect(index).toContain('| 0001 | [First / pipe](0001-first.md) | Accepted |');
      expect(index).toContain('| 0002 | [Second](0002-second.md) | Unspecified |');
      fs.writeFileSync(path.join(dir, '0002-other.md'), '# Other\n');
      expect(main(['--check'], root)).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
