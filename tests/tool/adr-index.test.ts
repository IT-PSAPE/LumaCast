// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { areaOf, duplicateNumbers, main, missingStatuses, readAdrs, renderIndex } from '../../tool/adr-index.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('ADR index', () => {
  it('has unique ADR numbers', () => {
    expect(duplicateNumbers(readAdrs(path.join(ROOT, 'docs/adr')))).toEqual([]);
  });

  it('keeps docs/adr/README.md current', () => {
    const adrs = readAdrs(path.join(ROOT, 'docs/adr'));
    expect(fs.readFileSync(path.join(ROOT, 'docs/adr/README.md'), 'utf8')).toBe(renderIndex(adrs));
  });

  it('gives every ADR in the repository a recognised status', () => {
    const adrs = readAdrs(path.join(ROOT, 'docs/adr'));
    expect(missingStatuses(adrs)).toEqual([]);
    expect(renderIndex(adrs)).not.toMatch(/\| (Unspecified|Missing) \|$/m);
  });

  it('groups records by app from the file slug', () => {
    expect(areaOf('0066-lumastream-audio-monitoring.md')).toBe('Stream');
    expect(areaOf('0120-stream-recording.md')).toBe('Stream');
    expect(areaOf('0123-chord-mediabunny-lifecycle-patch.md')).toBe('Chord');
    expect(areaOf('0126-standalone-soundboard.md')).toBe('Soundboard');
    expect(areaOf('0130-cloud-install-trust-and-safe-replacement.md')).toBe('Cloud');
    expect(areaOf('0134-flux-journaled-catalog.md')).toBe('Flux');
    expect(areaOf('0005-canonical-transactional-sqlite-migrations.md')).toBe('Cast and shared platform');
  });

  it('writes, checks, and rejects duplicates in a scratch tree', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-index-'));
    try {
      const dir = path.join(root, 'docs', 'adr');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '0001-first.md'), '# ADR-0001: First | pipe\n\n## Status\n\nAccepted; superseded by ADR-0002.\n');
      fs.writeFileSync(path.join(dir, '0002-second.md'), '# Second\n\n- Status: Superseded by ADR-0003\n');
      fs.writeFileSync(path.join(dir, '0003-lumastream-third.md'), '# Third\n\nStatus: Accepted\n');
      expect(main(['--check'], root)).toBe(1);
      expect(main([], root)).toBe(0);
      expect(main(['--check'], root)).toBe(0);
      const index = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
      expect(index).toContain('| 0001 | [First / pipe](0001-first.md) | Accepted |');
      expect(index).toContain('| 0002 | [Second](0002-second.md) | Superseded |');
      expect(index.indexOf('## Stream')).toBeGreaterThan(index.indexOf('0002-second.md'));
      expect(index).toContain('| 0003 | [Third](0003-lumastream-third.md) | Accepted |');
      fs.writeFileSync(path.join(dir, '0002-other.md'), '# Other\n\nStatus: Accepted\n');
      expect(main(['--check'], root)).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects records with a missing or unknown status', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-index-'));
    try {
      const dir = path.join(root, 'docs', 'adr');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '0001-none.md'), '# None\n\nNo status anywhere.\n');
      expect(main([], root)).toBe(1);
      fs.writeFileSync(path.join(dir, '0001-none.md'), '# None\n\nStatus: Maybe later\n');
      expect(main([], root)).toBe(1);
      expect(fs.existsSync(path.join(dir, 'README.md'))).toBe(false);
      fs.writeFileSync(path.join(dir, '0001-none.md'), '# None\n\n## Status\n\nDeprecated.\n');
      expect(main([], root)).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
