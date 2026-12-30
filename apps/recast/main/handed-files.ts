import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * The files named on a command line, from any program: absolute paths to files that exist. Switches, Chromium's own
 * included, and everything else are left out. The first argument is the program itself, and run from source Electron
 * is started with the app's place before anything else.
 */
export async function filesFromArguments(argv: readonly string[], fromSource = false): Promise<string[]> {
  const named = argv.slice(1).filter((argument) => !argument.startsWith('-')).slice(fromSource ? 1 : 0);
  const found = await Promise.all(named.map(async (argument) => {
    try { return path.isAbsolute(argument) && (await stat(argument)).isFile(); } catch { return false; }
  }));
  return named.filter((_argument, index) => found[index]);
}

/** Files other programs handed over. They wait here until the window asks for them, which it also does when it starts. */
export class HandedFiles {
  private waiting: string[] = [];

  constructor(private readonly tellWindow: () => void) {}

  add(paths: readonly string[]) {
    if (!paths.length) return;
    this.waiting.push(...paths);
    this.tellWindow();
  }

  take(): string[] {
    return this.waiting.splice(0);
  }
}
