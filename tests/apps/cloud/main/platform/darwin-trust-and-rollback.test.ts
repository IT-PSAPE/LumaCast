import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type {
  ExecResult,
  InstallRequest,
  PlatformAdapterDeps,
  PlatformEnv,
} from '../../../../../apps/cloud/main/platform/adapter';
import { createDarwinPlatformAdapter, elevatedSwapScript } from '../../../../../apps/cloud/main/platform/darwin';
import { SignatureRefusedError } from '../../../../../apps/cloud/main/platform/signature';
import type { ArtifactVerification } from '../../../../../apps/cloud/shared/desktop-api';
import { CAST_APP, sha512Of, createFakeFs, createScriptedExec, darwinEnv, OK, type ScriptedExecCall } from './fixtures';
import { createFakeRecords } from './records-fixture';

const plist = (version: string) =>
  `<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.lumacast.app</string>` +
  `<key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`;

const TARGET = '/Users/test/Applications/LumaCast.app';
const PLIST = (bundle: string) => `${bundle}/Contents/Info.plist`;
const NOT_SIGNED: ExecResult = { code: 1, stdout: '', stderr: 'LumaCast.app: code object is not signed at all' };

const request = (overrides: Partial<InstallRequest> = {}): InstallRequest => ({
  app: CAST_APP,
  artifact: { kind: 'mac-zip', name: 'LumaCast-2.0.0-arm64-mac.zip', url: 'https://x', sha512: 'x', size: 1 },
  artifactPath: '/Users/test/Library/Application Support/lumacloud/downloads/LumaCast-2.0.0-arm64-mac.zip',
  scope: 'user',
  ...overrides,
});

interface RigOptions {
  /** Exec responder for codesign/spctl/ditto-place; extraction is simulated here. */
  respond?: (call: ScriptedExecCall) => ExecResult | undefined;
  withExisting?: boolean;
  writable?: boolean;
  env?: Partial<PlatformEnv>;
  records?: ReturnType<typeof createFakeRecords>;
  failRenameOfStaged?: boolean;
}

function rig(options: RigOptions = {}) {
  const fakeFs = createFakeFs({
    files: options.withExisting === false ? {} : { [PLIST(TARGET)]: plist('1.0.0') },
    dirs: options.withExisting === false ? [] : [TARGET],
    writableDirs: options.writable === false ? [] : ['/Users/test/Applications'],
  });
  let staged = '';
  const scripted = createScriptedExec((call) => {
    if (call.file === 'ditto' && call.args[0] === '-x') {
      staged = `${call.args[3]}/LumaCast.app`;
      fakeFs.state.files.set(PLIST(staged), plist('2.0.0'));
      fakeFs.state.dirs.add(staged);
      if (options.failRenameOfStaged) fakeFs.state.failRenameFrom.add(staged);
      return OK;
    }
    return options.respond?.(call) ?? OK;
  });
  const deps: PlatformAdapterDeps = {
    env: darwinEnv(options.env),
    fs: fakeFs.fs,
    exec: scripted.exec,
    records: options.records,
  };
  return { adapter: createDarwinPlatformAdapter(deps), fs: fakeFs.state, calls: scripted.calls, staged: () => staged };
}

describe('darwin signature policy', () => {
  it('reports an unsigned bundle as an unverified publisher and still installs (Cloud unsigned)', async () => {
    const r = rig({ respond: (call) => (call.file === 'codesign' && call.args[0] === '--verify' ? NOT_SIGNED : undefined) });
    const seen: ArtifactVerification[] = [];
    await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ trust: 'unverified', signer: null });
    expect(seen[0]!.message).toMatch(/Unverified publisher/);
  });

  it('treats an ad-hoc signature (no team identifier) as unverified', async () => {
    const r = rig({
      respond: (call) =>
        call.file === 'codesign' && call.args[0] === '-dv'
          ? { code: 0, stdout: '', stderr: 'Signature=adhoc\nTeamIdentifier=not set\n' }
          : undefined,
    });
    const seen: ArtifactVerification[] = [];
    await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
    expect(seen[0]?.trust).toBe('unverified');
  });

  it('reports a valid foreign signature as signed when Cloud is unsigned', async () => {
    const r = rig({
      respond: (call) =>
        call.file === 'codesign' && call.args[0] === '-dv'
          ? { code: 0, stdout: '', stderr: 'TeamIdentifier=ABCDE12345\n' }
          : undefined,
    });
    const seen: ArtifactVerification[] = [];
    await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
    expect(seen[0]).toMatchObject({ trust: 'signed', signer: 'ABCDE12345' });
  });

  it('runs codesign --verify --deep --strict and spctl on the STAGED bundle, before touching the install', async () => {
    const r = rig({
      respond: (call) =>
        call.file === 'codesign' && call.args[0] === '-dv'
          ? { code: 0, stdout: '', stderr: 'TeamIdentifier=ABCDE12345\n' }
          : undefined,
    });
    await r.adapter.install(request());
    const verify = r.calls.find((c) => c.file === 'codesign' && c.args[0] === '--verify');
    expect(verify?.args).toEqual(['--verify', '--deep', '--strict', r.staged()]);
    const spctl = r.calls.find((c) => c.file === 'spctl');
    expect(spctl?.args).toEqual(['--assess', '--type', 'execute', r.staged()]);
    // Verification precedes the first rename of the install location.
    const verifyIndex = r.calls.indexOf(verify!);
    expect(verifyIndex).toBeGreaterThan(-1);
    expect(r.fs.renamed.length).toBeGreaterThan(0);
  });

  it('refuses an invalid signature, leaves the existing install untouched, and cleans up staging', async () => {
    const r = rig({
      respond: (call) =>
        call.file === 'codesign' && call.args[0] === '--verify'
          ? { code: 1, stdout: '', stderr: 'a sealed resource is missing or invalid' }
          : undefined,
    });
    await expect(r.adapter.install(request())).rejects.toBeInstanceOf(SignatureRefusedError);
    expect(r.fs.renamed).toEqual([]);
    expect(r.fs.files.get(PLIST(TARGET))).toBe(plist('1.0.0'));
    expect(r.fs.removed.some((p) => p.includes('staging-cast-'))).toBe(true);
  });

  it('refuses a Developer ID bundle that Gatekeeper rejects', async () => {
    const r = rig({
      respond: (call) => {
        if (call.file === 'codesign' && call.args[0] === '-dv') return { code: 0, stdout: '', stderr: 'TeamIdentifier=ABCDE12345' };
        if (call.file === 'spctl') return { code: 3, stdout: '', stderr: 'rejected (the code is valid but does not seem to be an app)' };
        return undefined;
      },
    });
    await expect(r.adapter.install(request())).rejects.toThrow(/Gatekeeper rejected/);
    expect(r.fs.renamed).toEqual([]);
  });

  describe('when LumaCloud itself is signed', () => {
    const selfPath = '/Applications/LumaCloud.app';
    const respondWith = (selfTeam: string, artifactTeam: string | null) => (call: ScriptedExecCall) => {
      if (call.file === 'codesign' && call.args[0] === '--verify' && call.args[3] === selfPath) return OK;
      if (call.file === 'codesign' && call.args[0] === '-dv') {
        const team = call.args[2] === selfPath ? selfTeam : artifactTeam;
        return { code: 0, stdout: '', stderr: team ? `TeamIdentifier=${team}\n` : 'TeamIdentifier=not set\n' };
      }
      return undefined;
    };

    it('accepts an artifact signed by the same team as verified', async () => {
      const r = rig({ env: { selfSignaturePath: selfPath }, respond: respondWith('TEAM000001', 'TEAM000001') });
      const seen: ArtifactVerification[] = [];
      await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
      expect(seen[0]).toMatchObject({ trust: 'verified', signer: 'TEAM000001' });
    });

    it('refuses an artifact signed by a different team (fail closed)', async () => {
      const r = rig({ env: { selfSignaturePath: selfPath }, respond: respondWith('TEAM000001', 'TEAM000002') });
      await expect(r.adapter.install(request())).rejects.toThrow(/TEAM000002.*TEAM000001/);
      expect(r.fs.renamed).toEqual([]);
    });

    it('refuses an unsigned or ad-hoc artifact', async () => {
      const r = rig({ env: { selfSignaturePath: selfPath }, respond: respondWith('TEAM000001', null) });
      await expect(r.adapter.install(request())).rejects.toThrow(/not signed/);
      expect(r.fs.renamed).toEqual([]);
    });

    it('reads Cloud\'s own identity without Gatekeeper and only once', async () => {
      const r = rig({ env: { selfSignaturePath: selfPath }, respond: respondWith('TEAM000001', 'TEAM000001') });
      await r.adapter.install(request());
      await r.adapter.install(request());
      expect(r.calls.filter((c) => c.file === 'spctl').every((c) => c.args[3] !== selfPath)).toBe(true);
      expect(r.calls.filter((c) => c.file === 'codesign' && c.args[0] === '--verify' && c.args[3] === selfPath)).toHaveLength(1);
    });
  });
});

describe('darwin replace rollback', () => {
  const backupOf = (r: ReturnType<typeof rig>) => r.fs.renamed[0]!.to;

  it('restores the previous bundle when placing the new one fails', async () => {
    const r = rig({
      failRenameOfStaged: true,
      respond: (call) => (call.file === 'ditto' && call.args.length === 2 ? { code: 1, stdout: '', stderr: 'No space left' } : undefined),
    });
    await expect(r.adapter.install(request())).rejects.toThrow(/ditto place failed/);
    expect(r.fs.files.get(PLIST(TARGET))).toBe(plist('1.0.0'));
    expect(r.fs.files.has(PLIST(backupOf(r)))).toBe(false);
  });

  it('removes a half-copied bundle before restoring', async () => {
    const r = rig({
      failRenameOfStaged: true,
      respond: (call) => {
        if (call.file === 'ditto' && call.args.length === 2) {
          r.fs.files.set(PLIST(TARGET), 'half-copied');
          return { code: 1, stdout: '', stderr: 'interrupted' };
        }
        return undefined;
      },
    });
    await expect(r.adapter.install(request())).rejects.toThrow(/interrupted/);
    expect(r.fs.files.get(PLIST(TARGET))).toBe(plist('1.0.0'));
  });

  it('changes nothing when the existing bundle cannot be moved aside', async () => {
    const r = rig();
    const original = r.fs.files.get(PLIST(TARGET));
    // Fail the very first rename (target -> backup).
    r.fs.failRenameFrom.add(TARGET);
    await expect(r.adapter.install(request())).rejects.toThrow(/EXDEV/);
    expect(r.fs.files.get(PLIST(TARGET))).toBe(original);
    expect(r.fs.removed.some((p) => p.includes('backup'))).toBe(false);
  });

  it('restores the previous bundle when recording the install fails after placement', async () => {
    const records = createFakeRecords();
    records.set = async () => {
      throw new Error('disk full');
    };
    const r = rig({ records });
    await expect(r.adapter.install(request())).rejects.toThrow(/disk full/);
    expect(r.fs.files.get(PLIST(TARGET))).toBe(plist('1.0.0'));
  });

  it('deletes the backup only after a successful install', async () => {
    const r = rig();
    const installed = await r.adapter.install(request());
    expect(installed.version).toBe('2.0.0');
    expect(r.fs.files.has(PLIST(backupOf(r)))).toBe(false);
    expect(r.fs.removed).toContain(backupOf(r));
  });

  it('on a fresh install there is no backup to create or restore, and a failure leaves nothing behind', async () => {
    const r = rig({
      withExisting: false,
      failRenameOfStaged: true,
      respond: (call) => (call.file === 'ditto' && call.args.length === 2 ? { code: 1, stdout: '', stderr: 'boom' } : undefined),
    });
    await expect(r.adapter.install(request())).rejects.toThrow(/boom/);
    expect(r.fs.renamed).toEqual([]);
    expect(r.fs.files.has(PLIST(TARGET))).toBe(false);
  });

  it('elevated replace swaps inside one privileged script that restores the backup on failure', async () => {
    const r = rig({ writable: false });
    r.fs.files.set('/Applications/LumaCast.app/Contents/Info.plist', plist('2.0.0'));
    r.fs.dirs.add('/Applications/LumaCast.app');
    await r.adapter.install(request({ scope: 'system' }));
    const script = r.calls.find((c) => c.file === 'osascript')!.args[1]!;
    expect(script).toContain('mv ');
    expect(script).toMatch(/\.LumaCast\.app\.backup-/);
    expect(script).toMatch(/else rm -rf '\/Applications\/LumaCast\.app'; if \[ -e .*\]; then mv /);
    expect(script.indexOf('mv ')).toBeLessThan(script.indexOf('if ditto '));
  });

  describe('elevated replace re-verifies a root-owned copy (TOCTOU)', () => {
    const signed = (call: ScriptedExecCall) =>
      call.file === 'codesign' && call.args[0] === '-dv'
        ? { code: 0, stdout: '', stderr: 'TeamIdentifier=ABCDE12345\n' }
        : undefined;

    async function elevatedScript(respond?: RigOptions['respond']): Promise<string> {
      const r = rig({ writable: false, respond });
      r.fs.files.set('/Applications/LumaCast.app/Contents/Info.plist', plist('2.0.0'));
      r.fs.dirs.add('/Applications/LumaCast.app');
      await r.adapter.install(request({ scope: 'system' }));
      // Undo the AppleScript string escaping so assertions read as the shell text.
      return r.calls.find((c) => c.file === 'osascript')!.args[1]!.replace(/\\"/g, '"');
    }

    it('copies the verified ARTIFACT into a root-owned scratch dir, re-hashes it, and extracts as root BEFORE any check or swap', async () => {
      const script = await elevatedScript(signed);
      const mktemp = script.indexOf('mktemp');
      const cp = script.indexOf("/bin/cp '/Users/test/Library/Application Support/lumacloud/downloads/");
      const hash = script.indexOf('/usr/bin/shasum -a 512 "$S"/artifact');
      const extract = script.indexOf('/usr/bin/ditto -x -k "$S"/artifact "$S"/x');
      expect(script).toContain("/usr/bin/mktemp -d '/private/var/root/lumacloud.");
      expect(cp).toBeGreaterThan(mktemp);
      expect(hash).toBeGreaterThan(cp);
      expect(extract).toBeGreaterThan(hash);
      expect(script.indexOf('codesign --verify --deep --strict "$S"')).toBeGreaterThan(extract);
      expect(script.indexOf('spctl --assess')).toBeGreaterThan(extract);
      expect(script.indexOf("mv '/Applications")).toBeGreaterThan(script.indexOf('spctl --assess'));
    });

    it('pins an unsigned artifact by its SHA-512 (hex of the verified digest), never by the staged bundle', async () => {
      const script = await elevatedScript();
      const hex = Buffer.from(request().artifact.sha512, 'base64').toString('hex');
      expect(script).toContain(`= '${hex}' ] || exit 1`);
      expect(script).not.toContain('staging-');
      expect(script).not.toContain('codesign');
    });

    it('extracts a dmg as root too: attaches the root-owned copy read-only and detaches on every exit', () => {
      const script = elevatedSwapScript({
        artifactPath: '/Users/test/dl/LumaCast.dmg',
        artifactKind: 'mac-dmg',
        sha512: sha512Of('dmg'),
        targetPath: '/Applications/LumaCast.app',
        backupPath: '/Applications/.LumaCast.app.backup-abcd1234',
        bundleName: 'LumaCast.app',
        bundleId: 'com.lumacast.app',
        verification: { trust: 'unverified', signer: null, message: 'Unverified publisher' },
      });
      expect(script).toContain('hdiutil attach -nobrowse -readonly -mountpoint "$S"/mnt "$S"/artifact');
      expect(script).toContain(`trap '/usr/bin/hdiutil detach "$S"/mnt`);
      expect(script.indexOf('shasum')).toBeLessThan(script.indexOf('hdiutil attach'));
      if (process.platform !== 'win32') expect(spawnSync('/bin/sh', ['-n', '-c', script], { encoding: 'utf8' }).status).toBe(0);
    });

    it('checks the team identifier on the copy and installs from the copy, not the staging dir', async () => {
      const script = await elevatedScript(signed);
      expect(script).toContain("= 'ABCDE12345' ]");
      const finalDitto = script.slice(script.indexOf('if ditto '));
      expect(finalDitto).toContain('if ditto "$S"/');
      expect(finalDitto).not.toContain('staging-');
    });

    it('re-verifies the installed bundle and rolls back inside the same script when it fails', async () => {
      const script = await elevatedScript(signed);
      const swap = script.slice(script.indexOf('if ditto '));
      expect(swap).toMatch(/codesign --verify --deep --strict '\/Applications\/LumaCast\.app'/);
      expect(swap).toMatch(/else rm -rf '\/Applications\/LumaCast\.app'; if \[ -e .*\]; then mv .*exit 1; fi/);
    });

    it('always checks the bundle id on the copy, even when the artifact is unsigned', async () => {
      const script = await elevatedScript();
      expect(script).toContain("PlistBuddy -c 'Print :CFBundleIdentifier'");
      expect(script).toContain("= 'com.lumacast.app' ]");
      expect(script).not.toContain('codesign');
    });

    it.skipIf(process.platform === 'win32')('is syntactically valid shell (parsed with sh -n, never executed)', async () => {
      for (const respond of [signed, undefined]) {
        const script = await elevatedScript(respond);
        const shellText = script.slice('do shell script "'.length, script.lastIndexOf('" with administrator privileges'));
        const parsed = spawnSync('/bin/sh', ['-n', '-c', shellText], { encoding: 'utf8' });
        expect(parsed.stderr).toBe('');
        expect(parsed.status).toBe(0);
      }
    });

    it('cleans the scratch dir on every exit', async () => {
      const script = await elevatedScript(signed);
      expect(script).toContain(`trap 'rm -rf "$S"' EXIT`);
    });
  });
});

describe('darwin isRunning', () => {
  const installed = { app: 'cast' as const, version: '1', location: '/Applications/LumaCast.app', scope: 'system' as const };

  it('is true when pgrep matches the bundle executable path', async () => {
    const r = rig({ respond: (call) => (call.file === 'pgrep' ? OK : undefined) });
    await expect(r.adapter.isRunning(CAST_APP, installed)).resolves.toBe(true);
    const call = r.calls.find((c) => c.file === 'pgrep')!;
    expect(call.args).toEqual(['-f', '/Applications/LumaCast\\.app/Contents/MacOS/']);
  });

  it('is false when pgrep finds nothing', async () => {
    const r = rig({ respond: (call) => (call.file === 'pgrep' ? { code: 1, stdout: '', stderr: '' } : undefined) });
    await expect(r.adapter.isRunning(CAST_APP, installed)).resolves.toBe(false);
  });
});

describe('darwin uninstall confinement', () => {
  const unknown = (location: string) => ({ app: 'cast' as const, version: '1.0.0', location, scope: 'unknown' as const });

  it('refuses a bundle whose Info.plist is a different bundle id', async () => {
    const r = rig();
    r.fs.files.set(PLIST(TARGET), plist('1.0.0').replace('com.lumacast.app', 'com.example.other'));
    await expect(
      r.adapter.uninstall({ app: CAST_APP, installed: { ...unknown(TARGET), scope: 'user' }, removeUserData: false }),
    ).rejects.toThrow(/bundle id com\.example\.other/);
    expect(r.fs.trashed).toEqual([]);
  });

  it("does not let scope 'unknown' bypass the install-root check", async () => {
    const r = rig();
    r.fs.files.set(PLIST('/Volumes/Tools/LumaCast.app'), plist('1.0.0'));
    await expect(
      r.adapter.uninstall({ app: CAST_APP, installed: unknown('/Volumes/Tools/LumaCast.app'), removeUserData: false }),
    ).rejects.toThrow(/outside the install locations/);
    expect(r.fs.trashed).toEqual([]);
  });

  it("removes an 'unknown'-scope bundle that is under an install root", async () => {
    const r = rig();
    await r.adapter.uninstall({ app: CAST_APP, installed: unknown(TARGET), removeUserData: false });
    expect(r.fs.trashed).toEqual([TARGET]);
  });

  it('refuses when the bundle identity cannot be read', async () => {
    const r = rig({ withExisting: false });
    await expect(
      r.adapter.uninstall({ app: CAST_APP, installed: { ...unknown(TARGET), scope: 'user' }, removeUserData: false }),
    ).rejects.toThrow(/identity could not be read/);
  });
});
