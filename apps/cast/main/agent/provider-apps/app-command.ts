import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** A provider app's command-line tool, and the environment to start it with. */
export interface AppCommand {
  file: string;
  env: NodeJS.ProcessEnv;
}

const LOGIN_SHELL_TIMEOUT_MS = 5_000;
const KILL_AFTER_MS = 2_000;
const MARK = '__lumacast__';
const IS_WINDOWS = process.platform === 'win32';

interface ShellEnvironment {
  path: string;
  variables: NodeJS.ProcessEnv;
}

/**
 * An app started from Finder or a desktop launcher gets a bare PATH, so the
 * person's own is read from their login shell. Interactive too: version
 * managers usually add themselves in `.zshrc` or `.bashrc`.
 */
async function readLoginShell(shell: string, variables: readonly string[]): Promise<ShellEnvironment | null> {
  const script = ['PATH', ...variables].map((name) => `echo ${MARK}; printenv ${name}`).join('; ');
  const child = spawn(shell, ['-ilc', script], {
    // Its own session: an interactive shell would otherwise try to take over the terminal LumaCast was started from.
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' },
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
  if (!(await exited(child, LOGIN_SHELL_TIMEOUT_MS)).finished) return null;
  const [shellPath = '', ...values] = output.split(MARK).slice(1).map((value) => value.trim());
  return {
    path: shellPath,
    variables: Object.fromEntries(variables.flatMap((name, index) => (values[index] ? [[name, values[index]]] : []))),
  };
}

/** Where installers put command-line tools, for when the shell doesn't say. */
async function commonDirs(home: string): Promise<string[]> {
  if (IS_WINDOWS) {
    const roaming = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [path.join(roaming, 'npm'), path.join(local, 'pnpm'), path.join(local, 'Volta', 'bin'), path.join(home, '.bun', 'bin')];
  }
  const nvm = path.join(home, '.nvm', 'versions', 'node');
  const versions = await fs.readdir(nvm).catch(() => []);
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...['.local/bin', '.npm-global/bin', '.volta/bin', '.bun/bin', '.cargo/bin', 'Library/pnpm', '.local/share/pnpm'].map((dir) => path.join(home, dir)),
    ...versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((version) => path.join(nvm, version, 'bin')),
  ];
}

async function findIn(dirs: readonly string[], name: string): Promise<string | null> {
  const names = IS_WINDOWS ? [`${name}.exe`, `${name}.cmd`] : [name];
  // A relative PATH entry would run whatever sits in LumaCast's own folder.
  for (const dir of dirs.filter((entry) => path.isAbsolute(entry))) {
    for (const candidate of names) {
      const file = path.join(dir, candidate);
      try {
        await fs.access(file, fs.constants.X_OK);
        if ((await fs.stat(file)).isFile()) return file;
      } catch { /* Not here. */ }
    }
  }
  return null;
}

/** Finds one command on this computer, however LumaCast was started. */
export class AppCommandFinder {
  private shell: Promise<ShellEnvironment | null> | null = null;

  constructor(
    private readonly name: string,
    private readonly options: {
      /** Settings of the app that a person may have made in their shell. */
      shellVariables: readonly string[];
      /** Variables that would change what the app does or whose account it uses. */
      withheldVariables: readonly string[];
      /** Folders besides the usual ones, such as the inside of a desktop app. */
      extraDirs?: readonly string[];
      home?: string;
      shell?: string | null;
    },
  ) {}

  async find(): Promise<AppCommand | null> {
    const ownDirs = (process.env.PATH ?? '').split(path.delimiter);
    const common = await commonDirs(this.options.home ?? os.homedir());
    const extra = this.options.extraDirs ?? [];
    const own = await findIn(ownDirs, this.name);
    // Slow with a heavy shell setup, so it is asked once and only if needed.
    const shell = own ? null : await (this.shell ??= this.readShell());
    const shellDirs = shell?.path.split(path.delimiter) ?? [];
    const file = own ?? await findIn([...shellDirs, ...common, ...extra], this.name);
    if (!file) return null;

    const env: NodeJS.ProcessEnv = { ...shell?.variables, ...process.env };
    for (const name of this.options.withheldVariables) delete env[name];
    // An npm-installed command is a script that needs `node`, usually beside it.
    // Windows spells it `Path`; two spellings of one variable would leave the choice to chance.
    for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
    env.PATH = [...new Set([path.dirname(file), ...shellDirs, ...ownDirs, ...common])].filter(Boolean).join(path.delimiter);
    return { file, env };
  }

  private readShell(): Promise<ShellEnvironment | null> {
    const shell = this.options.shell === undefined ? process.env.SHELL ?? '/bin/zsh' : this.options.shell;
    if (IS_WINDOWS || !shell) return Promise.resolve(null);
    return readLoginShell(shell, this.options.shellVariables).catch(() => null);
  }
}

/** Starts the command so that `endProcess` can reach everything it starts in turn. */
export function startCommand(command: AppCommand, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio: 'ignore' | 'pipe' }): ChildProcess {
  // Node runs a `.cmd` only through a shell. Callers keep quotes and shell characters out of `args`.
  const viaShell = IS_WINDOWS && command.file.toLowerCase().endsWith('.cmd');
  return spawn(viaShell ? `"${command.file}"` : command.file, [...args], {
    cwd: options.cwd,
    env: { ...command.env, ...options.env },
    stdio: options.stdio === 'pipe' ? ['pipe', 'pipe', 'ignore'] : 'ignore',
    detached: !IS_WINDOWS,
    shell: viaShell,
    windowsHide: true,
  });
}

function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    if (IS_WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    // Negative: the whole group, so a wrapper script can't leave its child behind.
    else process.kill(-child.pid, signal);
  } catch { /* Already gone. */ }
}

/** Ends a process and everything it started. `now` leaves no time to tidy up, for when LumaCast itself is quitting. */
export function endProcess(child: ChildProcess, now = false): void {
  child.stdin?.end();
  if (now) {
    signalTree(child, 'SIGKILL');
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalTree(child, 'SIGTERM');
  const timer = setTimeout(() => signalTree(child, 'SIGKILL'), KILL_AFTER_MS);
  child.once('close', () => clearTimeout(timer));
}

/** Waits for a process to finish, and ends it if it takes too long. */
export function exited(child: ChildProcess, timeoutMs: number): Promise<{ finished: boolean; code: number | null }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      endProcess(child);
      resolve({ finished: false, code: null });
    }, timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ finished: true, code });
    });
  });
}
