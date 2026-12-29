import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

// A small rotating JSON-lines log for the "Open logs" button. Electron's logs
// folder is otherwise empty (everything went to the console). Electron-free so
// it is unit-testable. Synchronous appends are deliberate: volume is a few
// lines per operation, and an error written just before a crash or quit must
// already be on disk. A write failure never throws into the caller.

export type LogLevel = 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export interface AppLog {
  info: (event: string, fields?: LogFields) => void;
  warn: (event: string, fields?: LogFields) => void;
  error: (event: string, fields?: LogFields) => void;
}

export const noopLog: AppLog = { info: () => {}, warn: () => {}, error: () => {} };

export interface RotatingLogOptions {
  directory: string;
  /** Default `cloud.log`. */
  fileName?: string;
  /** Rotate once the active file would pass this size. Default 1 MiB. */
  maxBytes?: number;
  /** Total files kept (active + rotated `.1`, `.2`, ...). Default 3. */
  maxFiles?: number;
  now?: () => Date;
}

/** Message, name and code, and those of its cause: never the stack or any field the error happens to carry. */
export function describeError(error: unknown): LogFields {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return { name: error.name, message: error.message, ...(typeof code === 'string' ? { code } : {}), ...(error.cause instanceof Error ? { cause: describeError(error.cause) } : {}) };
  }
  return { message: String(error) };
}

export function createRotatingLog(options: RotatingLogOptions): AppLog {
  const fileName = options.fileName ?? 'cloud.log';
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const maxFiles = Math.max(1, options.maxFiles ?? 3);
  const activePath = path.join(options.directory, fileName);
  const now = options.now ?? (() => new Date());
  let size: number | null = null;

  const rotate = (): void => {
    // Oldest first: <name>.<maxFiles-1> is dropped, the rest shift up one.
    rmSync(`${activePath}.${maxFiles - 1}`, { force: true });
    for (let index = maxFiles - 2; index >= 1; index -= 1) {
      try {
        renameSync(`${activePath}.${index}`, `${activePath}.${index + 1}`);
      } catch {
        // Missing slot: nothing to shift.
      }
    }
    if (maxFiles > 1) renameSync(activePath, `${activePath}.1`);
    else rmSync(activePath, { force: true });
    size = 0;
  };

  const write = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    try {
      mkdirSync(options.directory, { recursive: true });
      if (size === null) {
        try {
          size = statSync(activePath).size;
        } catch {
          size = 0;
        }
      }
      // `ts`, `level` and `event` win over any same-named field.
      const line = `${JSON.stringify({ ...fields, ts: now().toISOString(), level, event })}\n`;
      const bytes = Buffer.byteLength(line);
      if (size > 0 && size + bytes > maxBytes) rotate();
      appendFileSync(activePath, line);
      size += bytes;
    } catch (error) {
      console.error('[app-log] could not write the log file', error);
    }
  };

  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}
