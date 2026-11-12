// Runs the real privileged deb script under /bin/sh with stubbed dpkg tools
// (this is not root and never touches the real package database).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRIVILEGED_DEB_INSTALL_SCRIPT } from '../../../../../apps/cloud/main/platform/linux';

const posix = process.platform !== 'win32';

describe.skipIf(!posix)('privileged deb install script (real shell, stubbed dpkg)', () => {
  let root: string;
  let bin: string;
  let log: string;
  let deb: string;
  const content = 'deb-bytes';
  const hex = createHash('sha512').update(content).digest('hex');

  function stub(name: string, body: string): void {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  }

  function run(expectedHex: string, packageName = 'lumacast', packageOnDisk = 'lumacast') {
    stub('dpkg-deb', `echo ${packageOnDisk}`);
    return spawnSync('/bin/sh', ['-c', PRIVILEGED_DEB_INSTALL_SCRIPT, 'lumacloud-install', deb, packageName, expectedHex], {
      env: { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: root },
      encoding: 'utf8',
    });
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'deb-script-'));
    bin = path.join(root, 'bin');
    mkdirSync(bin);
    log = path.join(root, 'dpkg.log');
    deb = path.join(root, 'download.deb');
    writeFileSync(deb, content);
    stub('sha512sum', 'exec shasum -a 512 "$@"');
    stub('dpkg', `echo "$@" >> '${log}'; [ -f "$2" ]`);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('installs a verified copy, not the user-writable original', () => {
    const result = run(hex);
    expect(result.status).toBe(0);
    const invoked = readFileSync(log, 'utf8').trim();
    expect(invoked.startsWith('-i ')).toBe(true);
    expect(invoked).not.toContain(deb);
  });

  it('refuses when the file no longer matches the verified hash (swap after check)', () => {
    const result = run(hex);
    expect(result.status).toBe(0);
    writeFileSync(deb, 'swapped-by-attacker');
    rmSync(log);
    const swapped = run(hex);
    expect(swapped.status).toBe(3);
    expect(swapped.stderr).toContain('checksum changed');
    expect(existsSync(log)).toBe(false);
  });

  it('refuses a package whose name is not the expected one', () => {
    const result = run(hex, 'lumacast', 'other-package');
    expect(result.status).toBe(4);
    expect(existsSync(log)).toBe(false);
  });

  it('removes its temp directory', () => {
    run(hex);
    const leftovers = spawnSync('/bin/ls', [root], { encoding: 'utf8' }).stdout.split('\n');
    expect(leftovers.filter((name) => name.startsWith('tmp.'))).toEqual([]);
  });
});
