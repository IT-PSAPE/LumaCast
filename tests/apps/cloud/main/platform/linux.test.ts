import { describe, expect, it, vi } from 'vitest';
import type { ExecResult, InstallRequest, PlatformAdapterDeps, UninstallRequest } from '../../../../../apps/cloud/main/platform/adapter';
import { createLinuxPlatformAdapter, PRIVILEGED_DEB_INSTALL_SCRIPT } from '../../../../../apps/cloud/main/platform/linux';
import {
  CAST_APP,
  CLOUD_APP,
  createFakeFs,
  createScriptedExec,
  linuxEnv,
  OK,
  type FakeFsState,
  type ScriptedExecCall,
} from './fixtures';

interface Rig {
  deps: PlatformAdapterDeps;
  fs: FakeFsState;
  calls: ScriptedExecCall[];
}

function createRig(options: {
  files?: Record<string, string>;
  dirs?: string[];
  spawnDetached?: PlatformAdapterDeps['spawnDetached'];
  exec: (call: ScriptedExecCall) => ExecResult;
}): Rig {
  const fakeFs = createFakeFs({ files: options.files, dirs: options.dirs });
  const scripted = createScriptedExec(options.exec);
  return {
    deps: { env: linuxEnv(), fs: fakeFs.fs, exec: scripted.exec, spawnDetached: options.spawnDetached },
    fs: fakeFs.state,
    calls: scripted.calls,
  };
}

function modelSymlinkedApplications(rig: Rig): void {
  const lexicalDir = '/home/test/Applications';
  const originalRealPath = rig.deps.fs.realPath;
  rig.deps.fs.realPath = async (location) => {
    if (location === lexicalDir) return '/mnt/apps';
    if (location.startsWith(`${lexicalDir}/`)) {
      if (rig.fs.files.has(location)) return location.replace(lexicalDir, '/mnt/apps');
      const error = new Error(`ENOENT: no such path ${location}`) as NodeJS.ErrnoException;
      error.code = 'ENOENT';
      throw error;
    }
    return originalRealPath(location);
  };
}

const DEB_SHA512 = Buffer.alloc(64, 7).toString('base64');
const DEB_SHA512_HEX = Buffer.alloc(64, 7).toString('hex');

const NOT_FOUND: ExecResult = { code: 1, stdout: '', stderr: 'not found' };
const procStatus = (uid: number): string => `Name:\ttest\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;

describe('linux platform adapter', () => {
  it('installLocations: user is ~/Applications, system is /opt', () => {
    const rig = createRig({ exec: () => NOT_FOUND });
    const adapter = createLinuxPlatformAdapter(rig.deps);
    expect(adapter.installLocations()).toEqual({ user: '/home/test/Applications', system: '/opt' });
  });

  it('systemScopeWritable reads /opt', async () => {
    const fakeFs = createFakeFs({ writableDirs: ['/opt'] });
    const adapter = createLinuxPlatformAdapter({
      env: linuxEnv(),
      fs: fakeFs.fs,
      exec: createScriptedExec(() => NOT_FOUND).exec,
    });
    await expect(adapter.systemScopeWritable()).resolves.toBe(true);
  });

  describe('discover', () => {
    it('finds a dpkg-installed deb package first', async () => {
      const rig = createRig({
        exec: (call) => (call.file === 'dpkg-query' ? { code: 0, stdout: '1.2.3\n', stderr: '' } : NOT_FOUND),
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toEqual({
        app: 'cast',
        version: '1.2.3',
        location: '/opt/LumaCast',
        scope: 'system',
      });
      const dpkgCall = rig.calls.find((call) => call.file === 'dpkg-query');
      expect(dpkgCall?.args).toEqual(['-W', '-f=${Version}', 'lumacast']);
    });

    it('falls back to an AppImage in ~/Applications when no deb is installed', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage': 'binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toEqual({
        app: 'cast',
        version: '1.2.3',
        location: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage',
        scope: 'user',
      });
    });

    it('matches an AppImage without an arch token', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/Applications/LumaCast-1.2.3-linux.AppImage': 'binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toMatchObject({ version: '1.2.3' });
    });

    it('chooses the newest valid AppImage for this host from mixed directory entries', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: {
          '/home/test/Applications/LumaCast-9.0.0-arm64-linux.AppImage': 'wrong architecture',
          '/home/test/Applications/LumaCast-1.2.0-x64-linux.AppImage': 'older',
          '/home/test/Applications/LumaCast-1.10.0-x64-linux.AppImage': 'newer',
          '/home/test/Applications/LumaCast-canary-x64-linux.AppImage': 'invalid version',
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toEqual({
        app: 'cast',
        version: '1.10.0',
        location: '/home/test/Applications/LumaCast-1.10.0-x64-linux.AppImage',
        scope: 'user',
      });
    });

    it('prefers a host-specific AppImage over a generic one at the same version', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: {
          '/home/test/Applications/LumaCast-1.2.3-linux.AppImage': 'generic',
          '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage': 'x64',
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toMatchObject({
        location: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage',
      });
    });

    it('ignores an AppImage belonging to a different product', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/Applications/Lumaflux-1.0.0-x64-linux.AppImage': 'binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toBeNull();
    });

    it('returns null when neither a deb nor an AppImage is present', async () => {
      const rig = createRig({ exec: () => NOT_FOUND });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toBeNull();
    });
  });

  describe('install', () => {
    function appImageRequest(overrides: Partial<InstallRequest> = {}): InstallRequest {
      return {
        app: CAST_APP,
        artifact: {
          kind: 'linux-appimage',
          name: 'LumaCast-1.2.3-x64-linux.AppImage',
          url: 'https://x',
          sha512: 'x',
          size: 1,
        },
        artifactPath: '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage',
        scope: 'user',
        ...overrides,
      };
    }

    it('copies the AppImage into ~/Applications, chmods it 0o755, and discovers it', async () => {
      const rig = createRig({
        // The downloaded artifact `install()` is asked to copy from — a real
        // OperationQueue run would have already placed it here.
        files: { '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      const installed = await adapter.install(appImageRequest());
      expect(installed).toEqual({
        app: 'cast',
        version: '1.2.3',
        location: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage',
        scope: 'user',
      });
      // Staged next to the target, chmod'd, then renamed into place.
      expect(rig.fs.copied).toHaveLength(1);
      const staged = rig.fs.copied[0]!.to;
      expect(staged).toMatch(/^\/home\/test\/Applications\/\.LumaCast-1\.2\.3-x64-linux\.AppImage\.part-/);
      expect(rig.fs.chmods).toEqual([{ path: staged, mode: 0o755 }]);
      expect(rig.fs.renamed).toEqual([
        { from: staged, to: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage' },
      ]);
    });

    it('returns the published AppImage even when a system deb has precedence in discovery', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary' },
        exec: (call) => call.file === 'dpkg-query'
          ? { code: 0, stdout: '9.0.0\n', stderr: '' }
          : NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.install(appImageRequest())).resolves.toEqual({
        app: 'cast',
        version: '1.2.3',
        location: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage',
        scope: 'user',
      });
    });

    it('refuses to replace AppImages when the deb-preferred discovery masks a running AppImage sibling', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123'],
        files: {
          [oldPath]: 'running old AppImage',
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          '/proc/123/environ': `APPIMAGE=${oldPath}\0APPDIR=/tmp/.mount_LumaCast\0`,
        },
        exec: (call) => {
          if (call.file === 'dpkg-query') return { code: 0, stdout: '9.0.0\n', stderr: '' };
          return NOT_FOUND;
        },
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.discover(CAST_APP)).resolves.toMatchObject({ location: '/opt/LumaCast', scope: 'system' });
      await expect(adapter.install(appImageRequest())).rejects.toMatchObject({
        code: 'app-running',
        message: 'LumaCast is running. Quit it, then retry.',
      });
      expect(rig.fs.copied).toHaveLength(0);
      expect(rig.fs.files.has(oldPath)).toBe(true);
    });

    it('detects a Type 2 AppImage from its same-user APPIMAGE marker after exec into the mounted AppRun', async () => {
      const imagePath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123'],
        files: {
          [imagePath]: 'binary',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          '/proc/123/environ': `APPIMAGE=${imagePath}\0APPDIR=/tmp/.mount_LumaCast\0`,
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.isRunning(CAST_APP, {
        app: 'cast',
        version: '1.2.3',
        location: imagePath,
        scope: 'user',
      })).resolves.toBe(true);
      expect(rig.calls.filter((call) => call.file === 'pgrep')).toHaveLength(0);
    });

    it('matches the canonical APPIMAGE value when ~/Applications is a symlink', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const canonicalOldPath = '/mnt/apps/LumaCast-1.0.0-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123'],
        files: {
          [oldPath]: 'running old AppImage',
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          '/proc/123/environ': `APPIMAGE=${canonicalOldPath}\0APPDIR=/tmp/.mount_LumaCast\0`,
        },
        exec: () => NOT_FOUND,
      });
      modelSymlinkedApplications(rig);
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.install({
        app: CAST_APP,
        artifact: {
          kind: 'linux-appimage',
          name: 'LumaCast-1.2.3-x64-linux.AppImage',
          url: 'https://x',
          sha512: 'x',
          size: 1,
        },
        artifactPath: '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage',
        scope: 'user',
      })).rejects.toMatchObject({ code: 'app-running' });
      expect(rig.fs.copied).toHaveLength(0);
      expect(rig.calls.filter((call) => call.file === 'pgrep')).toHaveLength(0);
    });

    it('resolves an unpublished install target through the canonical symlinked install directory', async () => {
      const targetPath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const canonicalTargetPath = '/mnt/apps/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123'],
        files: {
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          '/proc/123/environ': `APPIMAGE=${canonicalTargetPath}\0APPDIR=/tmp/.mount_LumaCast\0`,
        },
        exec: () => NOT_FOUND,
      });
      modelSymlinkedApplications(rig);
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.install(appImageRequest())).rejects.toMatchObject({ code: 'app-running' });
      expect(rig.fs.copied).toHaveLength(0);
      expect(rig.fs.files.has(targetPath)).toBe(false);
      expect(rig.calls.filter((call) => call.file === 'pgrep')).toHaveLength(0);
    });

    it('uses canonical and lexical spellings for the pgrep fallback', async () => {
      const imagePath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const canonicalPath = '/mnt/apps/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self'],
        files: {
          [imagePath]: 'binary',
          '/proc/self/status': procStatus(1000),
        },
        exec: (call) => call.file === 'pgrep' && call.args[1] === canonicalPath.replaceAll('.', '\\.')
          ? OK
          : NOT_FOUND,
      });
      modelSymlinkedApplications(rig);
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.isRunning(CAST_APP, {
        app: 'cast',
        version: '1.2.3',
        location: imagePath,
        scope: 'user',
      })).resolves.toBe(true);
      expect(rig.calls.filter((call) => call.file === 'pgrep').map((call) => call.args[1]))
        .toEqual([imagePath.replaceAll('.', '\\.'), canonicalPath.replaceAll('.', '\\.')]);
    });

    it('keeps exact-path pgrep as a fallback after a readable procfs scan has no APPIMAGE match', async () => {
      const imagePath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123'],
        files: {
          [imagePath]: 'binary',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          '/proc/123/environ': 'APPDIR=/tmp/.mount_other\0',
        },
        exec: (call) => call.file === 'pgrep' && call.args[1] === imagePath.replaceAll('.', '\\.') ? OK : NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.isRunning(CAST_APP, {
        app: 'cast',
        version: '1.2.3',
        location: imagePath,
        scope: 'user',
      })).resolves.toBe(true);
      expect(rig.calls.filter((call) => call.file === 'pgrep').map((call) => call.args))
        .toEqual([['-f', imagePath.replaceAll('.', '\\.')]]);
    });

    it('skips unreadable and foreign-user proc entries, then falls back without treating them as running', async () => {
      const imagePath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123', '/proc/124', '/proc/125'],
        files: {
          [imagePath]: 'binary',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          // A foreign-user process advertises the image and must be ignored.
          '/proc/124/status': procStatus(2000),
          '/proc/124/environ': `APPIMAGE=${imagePath}\0`,
          // PID 125 has vanished between procfs enumeration and status read.
        },
        exec: () => NOT_FOUND,
      });
      const originalReadFile = rig.deps.fs.readFile;
      rig.deps.fs.readFile = async (filePath) => {
        if (filePath === '/proc/123/environ') {
          const error = new Error('EACCES') as NodeJS.ErrnoException;
          error.code = 'EACCES';
          throw error;
        }
        return originalReadFile(filePath);
      };
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.isRunning(CAST_APP, {
        app: 'cast',
        version: '1.2.3',
        location: imagePath,
        scope: 'user',
      })).resolves.toBe(false);
      expect(rig.calls.filter((call) => call.file === 'pgrep')).toHaveLength(1);
    });

    it('enumerates procfs once for a multi-candidate AppImage check', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const newPath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', '/proc/self', '/proc/123'],
        files: {
          [oldPath]: 'older',
          [newPath]: 'newer',
          '/proc/self/status': procStatus(1000),
          '/proc/123/status': procStatus(1000),
          '/proc/123/environ': `APPIMAGE=${oldPath}\0`,
        },
        exec: () => NOT_FOUND,
      });
      let procEnumerations = 0;
      const originalReadDir = rig.deps.fs.readDir;
      rig.deps.fs.readDir = async (dir) => {
        if (dir === '/proc') procEnumerations += 1;
        return originalReadDir(dir);
      };
      const adapter = createLinuxPlatformAdapter(rig.deps);

      await expect(adapter.isRunning(CAST_APP, {
        app: 'cast',
        version: '1.2.3',
        location: newPath,
        scope: 'user',
      })).resolves.toBe(true);
      expect(procEnumerations).toBe(1);
    });

    it('reports AppImage and deb installs as unverified (no OS signing on Linux)', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      const seen: string[] = [];
      await adapter.install(appImageRequest({ onVerification: (v) => seen.push(`${v.trust}:${v.message}`) }));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/^unverified:Unverified publisher/);
    });

    it('leaves the existing AppImage in place and cleans the partial copy when staging fails', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: {
          '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage': 'old binary',
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
        },
        exec: () => NOT_FOUND,
      });
      rig.deps.fs.chmod = async () => {
        throw new Error('EPERM');
      };
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.install(appImageRequest())).rejects.toThrow(/EPERM/);
      expect(rig.fs.files.get('/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage')).toBe('old binary');
      expect(rig.fs.files.has('/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage')).toBe(false);
      expect(rig.fs.removed.some((p) => p.includes('.part-'))).toBe(true);
    });

    it('rejects an artifact name that is not one plain file name', async () => {
      const rig = createRig({ dirs: ['/home/test/Applications'], exec: () => NOT_FOUND });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      const request = appImageRequest();
      await expect(
        adapter.install({ ...request, artifact: { ...request.artifact, name: '../evil.AppImage' } }),
      ).rejects.toThrow(/unsafe file name/);
    });

    it('refuses a deb whose package name is not the app\'s, before pkexec runs', async () => {
      const rig = createRig({
        exec: (call) => (call.file === 'dpkg-deb' ? { code: 0, stdout: 'other-package\n', stderr: '' } : NOT_FOUND),
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(
        adapter.install({
          app: CAST_APP,
          artifact: { kind: 'linux-deb', name: 'x.deb', url: 'https://x', sha512: 'x', size: 1 },
          artifactPath: '/tmp/x.deb',
          scope: 'system',
        }),
      ).rejects.toThrow(/expected "lumacast"/);
      expect(rig.calls.some((call) => call.file === 'pkexec')).toBe(false);
    });

    it('isRunning matches the AppImage path or the /opt directory with pgrep', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage': 'binary' },
        exec: (call) => (call.file === 'pgrep' ? OK : NOT_FOUND),
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(
        adapter.isRunning(CAST_APP, { app: 'cast', version: '1', location: '/opt/LumaCast', scope: 'system' }),
      ).resolves.toBe(true);
      expect(rig.calls.at(-1)?.args).toEqual(['-f', '/opt/LumaCast/']);
      await expect(
        adapter.isRunning(CAST_APP, {
          app: 'cast',
          version: '1.0.0',
          location: '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage',
          scope: 'user',
        }),
      ).resolves.toBe(true);
    });

    it('blocks replacement when an older compatible AppImage sibling is running', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const newPath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { [oldPath]: 'older', [newPath]: 'newer' },
        exec: (call) => (call.file === 'pgrep' && call.args[1] === oldPath.replaceAll('.', '\\.') ? OK : NOT_FOUND),
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.isRunning(CAST_APP, {
        app: 'cast',
        version: '1.2.3',
        location: newPath,
        scope: 'user',
      })).resolves.toBe(true);
      expect(rig.calls.filter((call) => call.file === 'pgrep').map((call) => call.args[1]))
        .toContain(oldPath.replaceAll('.', '\\.'));
    });

    it('removes an older AppImage of the same product', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: {
          '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage': 'old binary',
          // The downloaded artifact `install()` is asked to copy from.
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.install(appImageRequest());
      expect(rig.fs.removed).toContain('/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage');
      expect(rig.fs.files.has('/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage')).toBe(true);
    });

    it('does not recursively remove a matching directory while cleaning AppImage siblings', async () => {
      const rig = createRig({
        dirs: [
          '/home/test/Applications',
          '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage',
          '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage/data',
        ],
        files: {
          '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage/data/keep.txt': 'user data',
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.install(appImageRequest());
      expect(rig.fs.dirs.has('/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage')).toBe(true);
      expect(rig.fs.files.get('/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage/data/keep.txt')).toBe('user data');
      expect(rig.fs.removed).not.toContain('/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage');
    });

    it('attempts remaining sibling cleanup when one stale AppImage cannot be removed', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: {
          '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage': 'old 1',
          '/home/test/Applications/LumaCast-1.1.0-x64-linux.AppImage': 'old 2',
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
        },
        exec: () => NOT_FOUND,
      });
      const remove = rig.deps.fs.remove;
      rig.deps.fs.remove = async (filePath) => {
        if (filePath.endsWith('LumaCast-1.0.0-x64-linux.AppImage')) throw new Error('EACCES');
        await remove(filePath);
      };
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.install(appImageRequest())).rejects.toThrow(/failed to remove 1 stale AppImage/);
      expect(rig.fs.files.has('/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage')).toBe(true);
      expect(rig.fs.files.has('/home/test/Applications/LumaCast-1.1.0-x64-linux.AppImage')).toBe(false);
      expect(rig.fs.files.has('/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage')).toBe(true);
    });

    it('leaves an incompatible architecture AppImage untouched during install cleanup', async () => {
      const wrongArchPath = '/home/test/Applications/LumaCast-1.0.0-arm64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: {
          [wrongArchPath]: 'other architecture',
          '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.AppImage': 'downloaded binary',
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.install(appImageRequest());
      expect(rig.fs.files.has(wrongArchPath)).toBe(true);
      expect(rig.fs.removed).not.toContain(wrongArchPath);
    });

    it('refuses an AppImage name for another architecture', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-arm64-linux.AppImage': 'wrong architecture' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.install(appImageRequest({
        artifact: {
          kind: 'linux-appimage',
          name: 'LumaCast-1.2.3-arm64-linux.AppImage',
          url: 'https://x',
          sha512: 'x',
          size: 1,
        },
        artifactPath: '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-arm64-linux.AppImage',
      }))).rejects.toThrow(/for arm64 on x64/);
      expect(rig.fs.copied).toHaveLength(0);
    });

    it('installs a deb package with pkexec dpkg -i', async () => {
      const rig = createRig({
        exec: (call) => {
          if (call.file === 'pkexec') {
            return OK;
          }
          if (call.file === 'dpkg-deb') {
            return { code: 0, stdout: 'lumacast\n', stderr: '' };
          }
          if (call.file === 'dpkg-query') {
            return { code: 0, stdout: '1.2.3\n', stderr: '' };
          }
          return NOT_FOUND;
        },
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      const request: InstallRequest = {
        app: CAST_APP,
        artifact: { kind: 'linux-deb', name: 'LumaCast-1.2.3-x64-linux.deb', url: 'https://x', sha512: DEB_SHA512, size: 1 },
        artifactPath: '/home/test/.config/lumacloud/downloads/LumaCast-1.2.3-x64-linux.deb',
        scope: 'system',
      };
      const installed = await adapter.install(request);
      expect(installed.location).toBe('/opt/LumaCast');
      const pkexecCall = rig.calls.find((call) => call.file === 'pkexec');
      // One privileged script; values are positional arguments, never spliced into the script.
      expect(pkexecCall?.args).toEqual([
        '/bin/sh',
        '-c',
        PRIVILEGED_DEB_INSTALL_SCRIPT,
        'lumacloud-install',
        request.artifactPath,
        'lumacast',
        DEB_SHA512_HEX,
      ]);
    });

    describe('privileged deb script (TOCTOU)', () => {
      it('copies into a root-owned temp dir, re-verifies the hash and package there, and installs only the copy', () => {
        const script = PRIVILEGED_DEB_INSTALL_SCRIPT;
        const lines = script.split('\n');
        const at = (needle: string) => lines.findIndex((line) => line.includes(needle));
        expect(at('mktemp -d')).toBeGreaterThan(-1);
        expect(at('cp -- "$1"')).toBeGreaterThan(at('mktemp -d'));
        expect(at('sha512sum')).toBeGreaterThan(at('cp -- "$1"'));
        expect(at('dpkg-deb -f')).toBeGreaterThan(at('sha512sum'));
        expect(at('dpkg -i')).toBeGreaterThan(at('dpkg-deb -f'));
        expect(script).toContain('dpkg -i "$work/package.deb"');
        // dpkg never reads the user-writable original.
        expect(script).not.toMatch(/dpkg -i "\$1"/);
        expect(script).toContain('set -eu');
        expect(script).toContain('trap');
      });

      it('never interpolates the path or package into the script text', async () => {
        const rig = createRig({
          exec: (call) => (call.file === 'dpkg-deb' ? { code: 0, stdout: 'lumacast\n', stderr: '' } : call.file === 'dpkg-query' ? { code: 0, stdout: '1\n', stderr: '' } : OK),
        });
        const adapter = createLinuxPlatformAdapter(rig.deps);
        await adapter.install({
          app: CAST_APP,
          artifact: { kind: 'linux-deb', name: 'x.deb', url: 'https://x', sha512: DEB_SHA512, size: 1 },
          artifactPath: "/tmp/$(touch pwned)'; rm -rf /; '.deb",
          scope: 'system',
        });
        const pkexec = rig.calls.find((call) => call.file === 'pkexec')!;
        expect(pkexec.args[2]).toBe(PRIVILEGED_DEB_INSTALL_SCRIPT);
        expect(pkexec.args[2]).not.toContain('pwned');
      });

      it('refuses a release checksum that is not a SHA-512 digest, before pkexec', async () => {
        const rig = createRig({ exec: (call) => (call.file === 'dpkg-deb' ? { code: 0, stdout: 'lumacast\n', stderr: '' } : NOT_FOUND) });
        const adapter = createLinuxPlatformAdapter(rig.deps);
        await expect(
          adapter.install({
            app: CAST_APP,
            artifact: { kind: 'linux-deb', name: 'x.deb', url: 'https://x', sha512: 'x', size: 1 },
            artifactPath: '/tmp/x.deb',
            scope: 'system',
          }),
        ).rejects.toThrow(/SHA-512/);
        expect(rig.calls.some((call) => call.file === 'pkexec')).toBe(false);
      });

      it('surfaces the script failure (hash changed after verification)', async () => {
        const rig = createRig({
          exec: (call) =>
            call.file === 'pkexec'
              ? { code: 3, stdout: '', stderr: 'package checksum changed after verification' }
              : call.file === 'dpkg-deb'
                ? { code: 0, stdout: 'lumacast\n', stderr: '' }
                : NOT_FOUND,
        });
        const adapter = createLinuxPlatformAdapter(rig.deps);
        await expect(
          adapter.install({
            app: CAST_APP,
            artifact: { kind: 'linux-deb', name: 'x.deb', url: 'https://x', sha512: DEB_SHA512, size: 1 },
            artifactPath: '/tmp/x.deb',
            scope: 'system',
          }),
        ).rejects.toThrow(/checksum changed/);
      });
    });

    it('throws when pkexec dpkg -i fails', async () => {
      const rig = createRig({
        exec: (call) =>
          call.file === 'pkexec'
            ? { code: 1, stdout: '', stderr: 'dpkg error' }
            : call.file === 'dpkg-deb'
              ? { code: 0, stdout: 'lumacast\n', stderr: '' }
              : NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(
        adapter.install({
          app: CAST_APP,
          artifact: { kind: 'linux-deb', name: 'x.deb', url: 'https://x', sha512: DEB_SHA512, size: 1 },
          artifactPath: '/tmp/x.deb',
          scope: 'system',
        }),
      ).rejects.toThrow(/dpkg error/);
    });

    it('refuses to install LumaCloud onto itself', async () => {
      const rig = createRig({ exec: () => NOT_FOUND });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.install(appImageRequest({ app: CLOUD_APP }))).rejects.toThrow(
        'LumaCloud cannot install or remove itself',
      );
    });
  });

  describe('uninstall', () => {
    function baseUninstall(overrides: Partial<UninstallRequest> = {}): UninstallRequest {
      return {
        app: CAST_APP,
        installed: {
          app: 'cast',
          version: '1.2.3',
          location: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage',
          scope: 'user',
        },
        removeUserData: false,
        ...overrides,
      };
    }

    it('trashes an AppImage', async () => {
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage': 'binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.uninstall(baseUninstall());
      expect(rig.fs.trashed).toEqual(['/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage']);
    });

    it('trashes compatible same-app AppImages but preserves other architectures, products, and directories', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const selectedPath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const wrongArchPath = '/home/test/Applications/LumaCast-9.0.0-arm64-linux.AppImage';
      const otherProductPath = '/home/test/Applications/Lumaflux-1.0.0-x64-linux.AppImage';
      const directoryPath = '/home/test/Applications/LumaCast-0.9.0-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications', directoryPath],
        files: {
          [oldPath]: 'older',
          [selectedPath]: 'selected',
          [wrongArchPath]: 'wrong architecture',
          [otherProductPath]: 'other app',
          [`${directoryPath}/data.txt`]: 'keep directory',
        },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.uninstall(baseUninstall({
        installed: { app: 'cast', version: '1.2.3', location: selectedPath, scope: 'user' },
      }));
      expect(rig.fs.trashed).toEqual(expect.arrayContaining([oldPath, selectedPath]));
      expect(rig.fs.trashed).not.toContain(wrongArchPath);
      expect(rig.fs.trashed).not.toContain(otherProductPath);
      expect(rig.fs.trashed).not.toContain(directoryPath);
      expect(rig.fs.files.has(wrongArchPath)).toBe(true);
      expect(rig.fs.files.has(otherProductPath)).toBe(true);
      expect(rig.fs.files.get(`${directoryPath}/data.txt`)).toBe('keep directory');
    });

    it('refuses direct AppImage uninstall when an older sibling is running', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const selectedPath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { [oldPath]: 'running older', [selectedPath]: 'selected' },
        exec: (call) => (call.file === 'pgrep' && call.args[1] === oldPath.replaceAll('.', '\\.') ? OK : NOT_FOUND),
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.uninstall(baseUninstall({
        installed: { app: 'cast', version: '1.2.3', location: selectedPath, scope: 'user' },
      }))).rejects.toMatchObject({
        code: 'app-running',
        message: 'LumaCast is running. Quit it, then retry.',
      });
      expect(rig.fs.trashed).toEqual([]);
      expect(rig.fs.files.has(oldPath)).toBe(true);
      expect(rig.fs.files.has(selectedPath)).toBe(true);
    });

    it('attempts every compatible AppImage removal and permits retry after partial failure', async () => {
      const oldPath = '/home/test/Applications/LumaCast-1.0.0-x64-linux.AppImage';
      const selectedPath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { [oldPath]: 'older', [selectedPath]: 'selected' },
        exec: () => NOT_FOUND,
      });
      const trash = rig.deps.fs.trash;
      let rejectOlderOnce = true;
      rig.deps.fs.trash = async (filePath) => {
        if (filePath === oldPath && rejectOlderOnce) {
          rejectOlderOnce = false;
          throw new Error('EACCES');
        }
        await trash(filePath);
      };
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(adapter.uninstall(baseUninstall({
        installed: { app: 'cast', version: '1.2.3', location: selectedPath, scope: 'user' },
      }))).rejects.toThrow(/Failed to remove 1 AppImage file/);
      expect(rig.fs.trashed).toContain(selectedPath);
      await expect(adapter.discover(CAST_APP)).resolves.toMatchObject({ version: '1.0.0', location: oldPath });

      await adapter.uninstall(baseUninstall({
        installed: { app: 'cast', version: '1.0.0', location: oldPath, scope: 'user' },
      }));
      await expect(adapter.discover(CAST_APP)).resolves.toBeNull();
    });

    it('removes a deb package with pkexec dpkg -r', async () => {
      const rig = createRig({ exec: () => OK });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.uninstall(
        baseUninstall({ installed: { app: 'cast', version: '1.2.3', location: '/opt/LumaCast', scope: 'system' } }),
      );
      const pkexecCall = rig.calls.find((call) => call.file === 'pkexec');
      expect(pkexecCall?.args).toEqual(['dpkg', '-r', 'lumacast']);
    });

    it('leaves AppImages untouched when the selected installer kind is a deb', async () => {
      const imagePath = '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage';
      const rig = createRig({
        dirs: ['/home/test/Applications'],
        files: { [imagePath]: 'user AppImage' },
        exec: () => OK,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.uninstall(baseUninstall({
        installed: { app: 'cast', version: '2.0.0', location: '/opt/LumaCast', scope: 'system' },
      }));
      expect(rig.fs.trashed).toEqual([]);
      expect(rig.fs.files.has(imagePath)).toBe(true);
      expect(rig.calls.some((call) => call.file === 'pkexec')).toBe(true);
    });

    it('throws when pkexec dpkg -r fails', async () => {
      const rig = createRig({ exec: () => ({ code: 1, stdout: '', stderr: 'remove failed' }) });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(
        adapter.uninstall(
          baseUninstall({ installed: { app: 'cast', version: '1.2.3', location: '/opt/LumaCast', scope: 'system' } }),
        ),
      ).rejects.toThrow(/remove failed/);
    });

    it('removes user-data and updater-cache dirs when removeUserData is set', async () => {
      const rig = createRig({
        dirs: [
          '/home/test/Applications',
          '/home/test/.config/LumaCast',
          '/home/test/.cache/lumacast-updater',
        ],
        files: { '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage': 'binary' },
        exec: () => NOT_FOUND,
      });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await adapter.uninstall(baseUninstall({ removeUserData: true }));
      expect(rig.fs.removed).toContain('/home/test/.config/LumaCast');
      expect(rig.fs.removed).toContain('/home/test/.cache/lumacast-updater');
    });

    it('refuses to uninstall LumaCloud from itself', async () => {
      const rig = createRig({ exec: () => NOT_FOUND });
      const adapter = createLinuxPlatformAdapter(rig.deps);
      await expect(
        adapter.uninstall(
          baseUninstall({
            app: CLOUD_APP,
            installed: { app: 'cloud', version: '0.1.0', location: '/opt/LumaCloud', scope: 'system' },
          }),
        ),
      ).rejects.toThrow('LumaCloud cannot install or remove itself');
    });
  });

  it('launch spawns an AppImage location detached', async () => {
    const spawnDetached = vi.fn().mockResolvedValue(undefined);
    const rig = createRig({ exec: () => NOT_FOUND, spawnDetached });
    const adapter = createLinuxPlatformAdapter(rig.deps);
    await adapter.launch(CAST_APP, {
      app: 'cast',
      version: '1.2.3',
      location: '/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage',
      scope: 'user',
    });
    expect(spawnDetached).toHaveBeenCalledWith('/home/test/Applications/LumaCast-1.2.3-x64-linux.AppImage', []);
  });

  it('launch spawns the /opt executable for a deb install', async () => {
    const spawnDetached = vi.fn().mockResolvedValue(undefined);
    const rig = createRig({ exec: () => NOT_FOUND, spawnDetached });
    const adapter = createLinuxPlatformAdapter(rig.deps);
    await adapter.launch(CAST_APP, { app: 'cast', version: '1.2.3', location: '/opt/LumaCast', scope: 'system' });
    expect(spawnDetached).toHaveBeenCalledWith('/opt/LumaCast/lumacast', []);
  });

  it('revealPath is the install location', () => {
    const rig = createRig({ exec: () => NOT_FOUND });
    const adapter = createLinuxPlatformAdapter(rig.deps);
    expect(adapter.revealPath({ app: 'cast', version: '1.2.3', location: '/opt/LumaCast', scope: 'system' })).toBe(
      '/opt/LumaCast',
    );
  });
});
