import { describe, expect, it } from 'vitest';
import type { ExecResult, InstallRequest, PlatformAdapterDeps, PlatformEnv } from '../../../../../apps/cloud/main/platform/adapter';
import { createWin32PlatformAdapter } from '../../../../../apps/cloud/main/platform/win32';
import { SignatureRefusedError } from '../../../../../apps/cloud/main/platform/signature';
import type { ArtifactVerification } from '../../../../../apps/cloud/shared/desktop-api';
import { CAST_APP, sha512Of, createFakeFs, createScriptedExec, win32Env, OK, type ScriptedExecCall } from './fixtures';

const PROGRAMS = 'C:\\Users\\test\\AppData\\Local\\Programs';
const LOCATION = `${PROGRAMS}\\LumaCast`;
const INSTALLER = 'C:\\Users\\test\\AppData\\Roaming\\lumacloud\\downloads\\cast\\LumaCast-2.0.0-x64-win.exe';
const SELF = 'C:\\Users\\test\\AppData\\Local\\Programs\\LumaCloud\\LumaCloud.exe';

const sig = (status: string, subject?: string): ExecResult => ({
  code: 0,
  stdout: `STATUS=${status}\r\n${subject ? `SUBJECT=${subject}\r\n` : ''}`,
  stderr: '',
});

function rig(
  respond: (call: ScriptedExecCall) => ExecResult | undefined,
  env: Partial<PlatformEnv> = {},
  files: Record<string, string> = { [`${LOCATION}\\LumaCast.exe`]: 'exe', [INSTALLER]: 'installer' },
) {
  const fakeFs = createFakeFs({ files, dirs: [LOCATION] });
  const scripted = createScriptedExec((call) => respond(call) ?? OK);
  const deps: PlatformAdapterDeps = { env: win32Env(env), fs: fakeFs.fs, exec: scripted.exec };
  return { adapter: createWin32PlatformAdapter(deps), calls: scripted.calls, fs: fakeFs.state };
}

// The installer runs from a private staging copy, never from the downloads path.
const isStagedInstaller = (call: ScriptedExecCall) => /\\staging-cast-[0-9a-f]{8}\\LumaCast-2\.0\.0-x64-win\.exe$/.test(call.file);
const installerRan = (calls: ScriptedExecCall[]) => calls.some(isStagedInstaller);
const request = (overrides: Partial<InstallRequest> = {}): InstallRequest => ({
  app: CAST_APP,
  artifact: { kind: 'win-nsis', name: 'LumaCast-2.0.0-x64-win.exe', url: 'https://x', sha512: sha512Of('installer'), size: 1 },
  artifactPath: INSTALLER,
  scope: 'user',
  ...overrides,
});
const isAuthenticode = (call: ScriptedExecCall) =>
  call.file === 'powershell' && String(call.args.at(-1)).includes('Get-AuthenticodeSignature');

describe('win32 Authenticode policy', () => {
  it('checks the installer with Get-AuthenticodeSignature -LiteralPath before executing it', async () => {
    const r = rig((call) => (isAuthenticode(call) ? sig('NotSigned') : undefined));
    await r.adapter.install(request());
    const checkIndex = r.calls.findIndex(isAuthenticode);
    const runIndex = r.calls.findIndex(isStagedInstaller);
    expect(checkIndex).toBeGreaterThanOrEqual(0);
    expect(runIndex).toBeGreaterThan(checkIndex);
    expect(String(r.calls[checkIndex]!.args.at(-1))).toMatch(/-LiteralPath '.*\\staging-cast-[0-9a-f]{8}\\LumaCast-2\.0\.0-x64-win\.exe'/);
  });

  it('reports an unsigned installer as an unverified publisher and still runs it (Cloud unsigned)', async () => {
    const r = rig((call) => (isAuthenticode(call) ? sig('NotSigned') : undefined));
    const seen: ArtifactVerification[] = [];
    await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
    expect(seen[0]).toMatchObject({ trust: 'unverified', signer: null });
    expect(installerRan(r.calls)).toBe(true);
  });

  it('never runs an installer whose signature is present but invalid', async () => {
    for (const status of ['HashMismatch', 'NotTrusted', 'UnknownError']) {
      const r = rig((call) => (isAuthenticode(call) ? sig(status, 'CN=Luma Software') : undefined));
      await expect(r.adapter.install(request())).rejects.toBeInstanceOf(SignatureRefusedError);
      expect(installerRan(r.calls)).toBe(false);
    }
  });

  it('reports a valid foreign signature as signed when Cloud is unsigned', async () => {
    const r = rig((call) => (isAuthenticode(call) ? sig('Valid', 'CN="Luma Software, Inc.", O=Luma') : undefined));
    const seen: ArtifactVerification[] = [];
    await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
    expect(seen[0]).toMatchObject({ trust: 'signed', signer: 'Luma Software, Inc.' });
  });

  describe('when LumaCloud itself is signed', () => {
    const respond = (selfCn: string, artifactStatus: string, artifactCn: string) => (call: ScriptedExecCall) => {
      if (!isAuthenticode(call)) return undefined;
      return String(call.args.at(-1)).includes(SELF) ? sig('Valid', `CN=${selfCn}`) : sig(artifactStatus, `CN=${artifactCn}`);
    };

    it('runs an installer signed by the same publisher and reports it verified', async () => {
      const r = rig(respond('Luma Software', 'Valid', 'Luma Software'), { selfSignaturePath: SELF });
      const seen: ArtifactVerification[] = [];
      await r.adapter.install(request({ onVerification: (v) => seen.push(v) }));
      expect(seen[0]).toMatchObject({ trust: 'verified', signer: 'Luma Software' });
      expect(installerRan(r.calls)).toBe(true);
    });

    it('refuses a validly signed installer from a different publisher', async () => {
      const r = rig(respond('Luma Software', 'Valid', 'Somebody Else'), { selfSignaturePath: SELF });
      await expect(r.adapter.install(request())).rejects.toThrow(/Somebody Else.*Luma Software/);
      expect(installerRan(r.calls)).toBe(false);
    });

    it('refuses an unsigned installer (fail closed)', async () => {
      const r = rig(
        (call) => (isAuthenticode(call) ? (String(call.args.at(-1)).includes(SELF) ? sig('Valid', 'CN=Luma Software') : sig('NotSigned')) : undefined),
        { selfSignaturePath: SELF },
      );
      await expect(r.adapter.install(request())).rejects.toThrow(/not signed/);
      expect(installerRan(r.calls)).toBe(false);
    });

    it('fails closed when PowerShell cannot be run at all', async () => {
      const r = rig(
        (call) => {
          if (!isAuthenticode(call)) return undefined;
          if (String(call.args.at(-1)).includes(SELF)) return sig('Valid', 'CN=Luma Software');
          return { code: 1, stdout: '', stderr: 'blocked by policy' };
        },
        { selfSignaturePath: SELF },
      );
      await expect(r.adapter.install(request())).rejects.toBeInstanceOf(SignatureRefusedError);
      expect(installerRan(r.calls)).toBe(false);
    });
  });

  it('escapes a single quote in the file path', async () => {
    const downloadsDir = "C:\\Users\\o'brien\\downloads";
    const r = rig((call) => (isAuthenticode(call) ? sig('NotSigned') : undefined), { downloadsDir });
    await r.adapter.install(request());
    expect(String(r.calls.find(isAuthenticode)!.args.at(-1))).toContain("-LiteralPath 'C:\\Users\\o''brien\\downloads\\staging-cast-");
  });
});

describe('win32 installer TOCTOU', () => {
  const unsigned = (call: ScriptedExecCall) => (isAuthenticode(call) ? sig('NotSigned') : undefined);

  it('copies the download into a private staging dir, re-hashes the copy, and runs only the copy', async () => {
    const r = rig(unsigned, { userName: 'test' });
    await r.adapter.install(request());
    expect(r.fs.copied).toHaveLength(1);
    expect(r.fs.copied[0]!.from).toBe(INSTALLER);
    expect(r.fs.copied[0]!.to).toMatch(/\\downloads\\staging-cast-[0-9a-f]{8}\\LumaCast-2\.0\.0-x64-win\.exe$/);
    expect(r.calls.some((call) => call.file === INSTALLER)).toBe(false);
    const acl = r.calls.find((call) => call.file === 'icacls');
    expect(acl?.args).toEqual([expect.stringMatching(/staging-cast-/), '/inheritance:r', '/grant:r', 'test:(OI)(CI)F']);
    expect(r.fs.removed.some((path) => /staging-cast-[0-9a-f]{8}$/.test(path))).toBe(true);
  });

  it('refuses to run an installer whose bytes changed after the download was verified', async () => {
    const r = rig(unsigned, {}, { [`${LOCATION}\\LumaCast.exe`]: 'exe', [INSTALLER]: 'tampered' });
    await expect(r.adapter.install(request())).rejects.toThrow(/changed after it was verified/);
    expect(installerRan(r.calls)).toBe(false);
    expect(r.calls.some(isAuthenticode)).toBe(false);
  });

  it('removes the private copy even when the installer fails', async () => {
    const r = rig((call) => (isStagedInstaller(call) ? { code: 1, stdout: '', stderr: 'boom' } : unsigned(call)));
    await expect(r.adapter.install(request())).rejects.toThrow(/boom/);
    expect(r.fs.removed.some((path) => /staging-cast-[0-9a-f]{8}$/.test(path))).toBe(true);
  });
});

describe('win32 isRunning', () => {
  const installed = { app: 'cast' as const, version: '1', location: LOCATION, scope: 'user' as const };

  it('is true when tasklist lists the executable', async () => {
    const r = rig((call) =>
      call.file === 'tasklist' ? { code: 0, stdout: '"LumaCast.exe","1234","Console","1","90,000 K"\r\n', stderr: '' } : undefined,
    );
    await expect(r.adapter.isRunning(CAST_APP, installed)).resolves.toBe(true);
    expect(r.calls.find((c) => c.file === 'tasklist')!.args).toEqual(['/FI', 'IMAGENAME eq LumaCast.exe', '/FO', 'CSV', '/NH']);
  });

  it('is false when tasklist reports no tasks', async () => {
    const r = rig((call) =>
      call.file === 'tasklist' ? { code: 0, stdout: 'INFO: No tasks are running which match the specified criteria.\r\n', stderr: '' } : undefined,
    );
    await expect(r.adapter.isRunning(CAST_APP, installed)).resolves.toBe(false);
  });
});

describe('win32 uninstall confinement', () => {
  const entry = (name: string, values: Record<string, string>) =>
    [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\X',
      `    DisplayName    REG_SZ    ${name}`,
      ...Object.entries(values).map(([key, value]) => `    ${key}    REG_SZ    ${value}`),
      '',
    ].join('\r\n');
  const uninstallRequest = {
    app: CAST_APP,
    installed: { app: 'cast' as const, version: '1', location: LOCATION, scope: 'user' as const },
    removeUserData: false,
  };
  const withRegistry = (stdout: string) => (call: ScriptedExecCall) =>
    call.file === 'reg' ? { code: 0, stdout, stderr: '' } : undefined;

  it('parses the uninstall string into file and args and appends /S as an argument', async () => {
    const exe = `${LOCATION}\\Uninstall LumaCast.exe`;
    const r = rig(withRegistry(entry('LumaCast', { UninstallString: `"${exe}" /currentuser` })));
    await r.adapter.uninstall(uninstallRequest);
    expect(r.calls.find((c) => c.file === exe)!.args).toEqual(['/currentuser', '/S']);
  });

  it('refuses an uninstaller outside the app install directory', async () => {
    const r = rig(withRegistry(entry('LumaCast', { InstallLocation: LOCATION, QuietUninstallString: '"C:\\Windows\\System32\\cmd.exe" /c evil' })));
    await expect(r.adapter.uninstall(uninstallRequest)).rejects.toThrow(/outside/);
    expect(r.calls.some((c) => c.file.endsWith('cmd.exe'))).toBe(false);
  });

  it('refuses an install location outside the expected roots', async () => {
    const r = rig(withRegistry(entry('LumaCast', { InstallLocation: 'D:\\Games', QuietUninstallString: '"D:\\Games\\Uninstall.exe" /S' })));
    await expect(r.adapter.uninstall(uninstallRequest)).rejects.toThrow(/outside the install locations/);
  });

  it('refuses a non-.exe uninstaller', async () => {
    const r = rig(withRegistry(entry('LumaCast', { InstallLocation: LOCATION, QuietUninstallString: `"${LOCATION}\\uninstall.bat" /S` })));
    await expect(r.adapter.uninstall(uninstallRequest)).rejects.toThrow(/not an \.exe/);
  });

  it('refuses an entry with no recorded or inferable install location', async () => {
    const r = rig(withRegistry(entry('LumaCast', { QuietUninstallString: 'uninstall.exe /S' })));
    await expect(r.adapter.uninstall(uninstallRequest)).rejects.toThrow();
  });

  it('does not select an entry whose DisplayName merely contains the app name', async () => {
    const exe = `${LOCATION}\\Uninstall LumaCast.exe`;
    const r = rig(withRegistry(entry('LumaCast Helper Tools', { QuietUninstallString: `"${exe}" /S` })));
    await expect(r.adapter.uninstall(uninstallRequest)).rejects.toThrow(/No uninstall registry entry/);
  });
});
