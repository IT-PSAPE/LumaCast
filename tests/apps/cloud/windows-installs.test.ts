import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { suiteApp, type SuiteAppDescriptor } from '@lumacast/suite';
import type { ExecResult, PlatformAdapterDeps } from '../../../apps/cloud/main/platform/adapter';
import { createWin32PlatformAdapter } from '../../../apps/cloud/main/platform/win32';
import { OperationQueue } from '../../../apps/cloud/main/suite/operations';

const PROGRAMS = 'C:\\Users\\demo\\AppData\\Local\\Programs';
const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
/** The key of com.recast.app, the retired "Recast" 0.1.0 to 0.1.4 of April 2026. */
const OLD_KEY = 'd66400ac-867b-590c-91fd-29179f84fe0e';
const OLD_DIR = `${PROGRAMS}\\recast`;
const NEW_DIR = `${PROGRAMS}\\@lumacastrecast`;
const recast = suiteApp('recast');
const NEW_KEY = `HKCU\\${UNINSTALL}\\${recast.win.uninstallKey}`;
const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' });
const notFound: ExecResult = { code: 1, stdout: '', stderr: 'ERROR: The system was unable to find the specified registry key or value.' };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A Windows PC: its uninstall list, files and open programs, answering the tools the adapter runs. */
class FakePc {
  registry = new Map<string, Record<string, string>>();
  files = new Set<string>();
  processes: Array<{ id: number; path: string }> = [];
  commands: string[][] = [];
  /** What the started uninstaller does; by default a copy of it finishes the work 3 seconds later. */
  onUninstaller = (dir: string, key: string): void => { setTimeout(() => this.erase(dir, key), 3_000); };
  /** What reg.exe makes of a path in the console's code page. */
  print = (value: string): string => value;

  add(product: string, version: string, dir: string, key: string): void {
    const uninstaller = `${dir}\\Uninstall ${product}.exe`;
    this.registry.set(key, {
      DisplayName: `${product} ${version}`, DisplayVersion: version, Publisher: 'IT-PSAPE',
      UninstallString: `"${uninstaller}" /currentuser`, QuietUninstallString: `"${uninstaller}" /currentuser /S`,
      DisplayIcon: `${dir}\\${product}.exe,0`, NoModify: '0x1',
    });
    this.files.add(`${dir}\\${product}.exe`).add(uninstaller);
  }

  erase(dir: string, key?: string): void {
    for (const file of this.files) if (file.startsWith(`${dir}\\`)) this.files.delete(file);
    if (key) this.registry.delete(key);
  }

  private query(key: string, all: boolean): ExecResult {
    const entries = [...this.registry].filter(([name]) => name === key || (all && name.startsWith(`${key}\\`)));
    if (entries.length === 0) return notFound;
    return ok(entries.map(([name, values]) => [
      '', name.replace(/^HKCU/, 'HKEY_CURRENT_USER').replace(/^HKLM/, 'HKEY_LOCAL_MACHINE'),
      ...Object.entries(values).map(([value, data]) => `    ${value}    ${data.startsWith('0x') ? 'REG_DWORD' : 'REG_SZ'}    ${this.print(data)}`), '',
    ].join('\r\n')).join('\r\n'));
  }

  exec = async (file: string, args: readonly string[]): Promise<ExecResult> => {
    this.commands.push([file, ...args]);
    if (file === 'reg' && args[0] === 'query') return this.query(args[1]!, args.includes('/s'));
    if (file === 'reg') return this.registry.delete(args[1]!) ? ok() : notFound;
    if (file === 'tasklist') {
      const name = args[1]!.replace('IMAGENAME eq ', '');
      const open = this.processes.filter((process) => path.win32.basename(process.path) === name);
      return ok(open.length > 0 ? open.map(({ id }) => `"${name}","${id}","Console","1","90,000 K"`).join('\r\n') : 'INFO: No tasks are running which match the specified criteria.');
    }
    if (file === 'powershell') {
      const ending = /EndsWith\('([^']+)'/.exec(args.at(-1)!)![1]!;
      return ok(this.processes.filter((process) => process.path.endsWith(ending)).map(({ id }) => id).join('\r\n'));
    }
    if (/\\Uninstall [^\\]+\.exe$/.test(file)) {
      if (!this.files.has(file)) throw Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' });
      const key = [...this.registry].find(([, values]) => values.UninstallString?.includes(file))![0];
      this.onUninstaller(path.win32.dirname(file), key);
    }
    return ok();
  };

  fs = {
    exists: async (target: string) => [...this.files].some((file) => file === target || file.startsWith(`${target}\\`)),
    readDir: async (dir: string) => [...new Set([...this.files].filter((file) => file.startsWith(`${dir}\\`)).map((file) => file.slice(dir.length + 1).split('\\')[0]!))],
    remove: async (target: string) => {
      const name = path.win32.normalize(target);
      this.files.delete(name);
      this.erase(name);
    },
  };

  adapter = createWin32PlatformAdapter({
    env: { platform: 'win32', arch: 'x64', homeDir: 'C:\\Users\\demo', appDataDir: 'C:\\Users\\demo\\AppData\\Roaming', downloadsDir: 'C:\\downloads' },
    exec: this.exec, fs: this.fs,
  } as unknown as PlatformAdapterDeps);

  /** Runs one uninstall the way the app does, for up to `minutes`. */
  async uninstall(app: SuiteAppDescriptor, options: { removeUserData?: boolean; minutes?: number } = {}) {
    const queue = new OperationQueue({
      adapter: this.adapter, downloadsDir: 'C:\\downloads', platform: 'win32', arch: 'x64',
      discover: () => this.adapter.discover(app),
      settings: { get: () => ({ installScope: 'user', checkOnLaunch: true, checkInBackground: true, grants: [] }) },
      catalog: { releasesFor: () => [], metadataFor: async () => { throw new Error('unused'); } },
    });
    await queue.enqueueUninstall({ app: app.id, removeUserData: options.removeUserData });
    await vi.advanceTimersByTimeAsync((options.minutes ?? 3) * 60_000);
    return queue.operations()[0]!;
  }
}

function pcWithBothRecasts(): FakePc {
  const pc = new FakePc();
  pc.add('Recast', '0.1.4', OLD_DIR, `HKCU\\${UNINSTALL}\\${OLD_KEY}`);
  pc.add('Recast', '0.1.1', NEW_DIR, NEW_KEY);
  return pc;
}

describe('which program is installed', () => {
  it('does not take the retired Recast for the one LumaCloud manages', async () => {
    const pc = new FakePc();
    pc.add('Recast', '0.1.4', OLD_DIR, `HKCU\\${UNINSTALL}\\${OLD_KEY}`);
    expect(await pc.adapter.discover(recast)).toBeNull();
  });

  it("finds today's Recast beside the retired one", async () => {
    expect(await pcWithBothRecasts().adapter.discover(recast)).toEqual({ app: 'recast', version: '0.1.1', location: NEW_DIR, scope: 'user' });
  });

  it('finds an install in a folder the user picked, for all users too', async () => {
    const pc = new FakePc();
    pc.add('Lumaflux', '0.12.1', 'D:\\Photo\\Lumaflux', `HKLM\\${UNINSTALL}\\${suiteApp('flux').win.uninstallKey}`);
    expect(await pc.adapter.discover(suiteApp('flux'))).toEqual({ app: 'flux', version: '0.12.1', location: 'D:\\Photo\\Lumaflux', scope: 'system' });
  });

  it('is not installed once its folder is deleted by hand', async () => {
    const pc = pcWithBothRecasts();
    pc.erase(NEW_DIR);
    expect(await pc.adapter.discover(recast)).toBeNull();
  });

  it('survives letters reg.exe cannot print in the user name', async () => {
    const pc = new FakePc();
    pc.add('Recast', '0.1.1', NEW_DIR, NEW_KEY);
    pc.print = (value) => value.replace('demo', 'd\uFFFDmo');
    expect(await pc.adapter.discover(recast)).toMatchObject({ location: NEW_DIR });
    expect(await pc.uninstall(recast)).toMatchObject({ status: 'done' });
  });
});

describe('uninstalling', () => {
  it('waits for the copy of the uninstaller that does the work', async () => {
    const pc = pcWithBothRecasts();
    expect(await pc.uninstall(recast, { minutes: 1 / 60 })).toMatchObject({ status: 'removing' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pc.adapter.discover(recast)).toBeNull();
    expect(pc.registry.size).toBe(1);
    expect(pc.files.has(`${OLD_DIR}\\Recast.exe`)).toBe(true);
  });

  it('succeeds and clears the leftover entry when the files are already gone', async () => {
    const pc = pcWithBothRecasts();
    pc.erase(NEW_DIR);
    expect(await pc.uninstall(recast)).toMatchObject({ kind: 'uninstall', status: 'done', error: null });
    expect([...pc.registry.keys()]).toEqual([`HKCU\\${UNINSTALL}\\${OLD_KEY}`]);
    expect(pc.files.has(`${OLD_DIR}\\Recast.exe`)).toBe(true);
  });

  it('removes the app itself when its uninstaller is missing', async () => {
    const pc = pcWithBothRecasts();
    pc.files.delete(`${NEW_DIR}\\Uninstall Recast.exe`);
    expect(await pc.uninstall(recast)).toMatchObject({ status: 'done', error: null });
    expect([...pc.files]).toEqual([`${OLD_DIR}\\Recast.exe`, `${OLD_DIR}\\Uninstall Recast.exe`]);
    expect(pc.registry.size).toBe(1);
  });

  it('never deletes a folder the user picked, and says what to do instead', async () => {
    const pc = new FakePc();
    const flux = suiteApp('flux');
    pc.add('Lumaflux', '0.12.1', 'D:\\Photo', `HKCU\\${UNINSTALL}\\${flux.win.uninstallKey}`);
    pc.files.delete('D:\\Photo\\Uninstall Lumaflux.exe');
    pc.files.add('D:\\Photo\\holiday.jpg');
    expect(await pc.uninstall(flux)).toMatchObject({ status: 'failed', error: expect.stringContaining('Install Lumaflux again, then uninstall it.') });
    expect(pc.files.has('D:\\Photo\\holiday.jpg')).toBe(true);
  });

  it('can be retried after an uninstaller that never finished', async () => {
    const pc = pcWithBothRecasts();
    pc.onUninstaller = () => {};
    expect(await pc.uninstall(recast)).toMatchObject({ status: 'failed', error: 'The Recast uninstaller did not finish.' });
    expect(await pc.adapter.discover(recast)).not.toBeNull();
    pc.onUninstaller = (dir, key) => pc.erase(dir, key);
    expect(await pc.uninstall(recast)).toMatchObject({ status: 'done' });
  });

  it('finishes the job of an uninstaller that stopped after deleting the files', async () => {
    const pc = pcWithBothRecasts();
    pc.onUninstaller = (dir) => pc.erase(dir);
    expect(await pc.uninstall(recast)).toMatchObject({ status: 'done' });
    expect(pc.registry.has(NEW_KEY)).toBe(false);
  });

  it("deletes today's data but not the retired Recast's library or cache", async () => {
    const pc = pcWithBothRecasts();
    const data = 'C:\\Users\\demo\\AppData\\Roaming\\Recast';
    const local = 'C:\\Users\\demo\\AppData\\Local';
    const old = [`${data}\\recast.sqlite`, `${data}\\recast.sqlite-wal`, `${data}\\recast.bak-v3.sqlite`, `${data}\\ndi-output-config.json`, `${local}\\recast-updater\\installer.exe`];
    const today = [`${data}\\recast.json`, `${data}\\Local Storage\\leveldb`, `${local}\\@lumacastrecast-updater\\installer.exe`];
    for (const file of [...old, ...today]) pc.files.add(file);
    expect(await pc.uninstall(recast, { removeUserData: true })).toMatchObject({ status: 'done' });
    for (const file of old) expect(pc.files.has(file), file).toBe(true);
    for (const file of today) expect(pc.files.has(file), file).toBe(false);
  });
});

describe('an open app', () => {
  it('is told apart from an open retired Recast, and asked to close by process', async () => {
    const pc = pcWithBothRecasts();
    const installed = (await pc.adapter.discover(recast))!;
    pc.processes = [{ id: 11, path: `${OLD_DIR}\\Recast.exe` }];
    expect(await pc.adapter.isRunning(recast, installed)).toBe(false);
    pc.processes.push({ id: 22, path: `${NEW_DIR}\\Recast.exe` });
    expect(await pc.adapter.isRunning(recast, installed)).toBe(true);
    await pc.adapter.requestQuit!(recast, installed);
    expect(pc.commands.at(-1)).toEqual(['taskkill', '/PID', '22']);
  });

  it('counts as open when its path cannot be read', async () => {
    const pc = pcWithBothRecasts();
    const installed = (await pc.adapter.discover(recast))!;
    pc.processes = [{ id: 22, path: `${NEW_DIR}\\Recast.exe` }];
    const exec = pc.exec;
    const adapter = createWin32PlatformAdapter({
      env: { appDataDir: 'C:\\Users\\demo\\AppData\\Roaming' }, fs: pc.fs,
      exec: async (file: string, args: readonly string[]) => { if (file === 'powershell') throw new Error('blocked by policy'); return exec(file, args); },
    } as unknown as PlatformAdapterDeps);
    expect(await adapter.isRunning(recast, installed)).toBe(true);
    await adapter.requestQuit!(recast, installed);
    expect(pc.commands.at(-1)).toEqual(['taskkill', '/IM', 'Recast.exe']);
  });
});
