import { spawn, type ChildProcess } from 'node:child_process';
import { constants, setPriority } from 'node:os';

/** `size-unreachable`: no picture this FFmpeg can write fits in the size asked for. */
export type MediaToolCode = 'took-too-long' | 'disk-full' | 'size-unreachable' | 'failed';

export class MediaToolError extends Error {
  constructor(readonly code: MediaToolCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MediaToolError';
  }
}

export interface RunOptions {
  signal?: AbortSignal;
  /** FFmpeg only: seconds of the result written so far. */
  onProgress?: (seconds: number) => void;
  /** Milliseconds without any progress before the tool is stopped. There is no limit on the total time. */
  idleTimeout?: number;
  /** Receives output as it arrives. Left out, it is collected and returned. */
  stdout?: (chunk: Buffer) => void;
  cwd?: string;
  /** Gives way to everything else on the computer. */
  lowPriority?: boolean;
}

export interface RunResult { stdout: Buffer; /** The last part of what the tool logged. */ log: string }

const collectLimit = 256 * 1024 * 1024;
const logLimit = 65_536;
const closeDeadline = 10_000;
const idleChecks = 12;
/** Moving the index to the front rewrites the whole file, and FFmpeg says nothing meanwhile. */
const finishingTimeout = 30 * 60_000;
const diskFull = /no space left on device|disk quota exceeded|not enough space on the disk|ENOSPC|EDQUOT/i;
const running = new Set<ChildProcess>();
let watchingExit = false;

/** For the way out of an app: nothing may keep encoding after it is gone. */
export function killRunningEngines(): void {
  for (const child of running) child.kill('SIGKILL');
}

export function isDiskFull(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === 'ENOSPC' || code === 'EDQUOT' || diskFull.test(message ?? '');
}

/** Runs FFmpeg or ffprobe. Settles only once the child has closed, so its files can be removed safely. */
export function runEngine(executable: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const { signal, onProgress, idleTimeout = 120_000, stdout, cwd, lowPriority } = options;
  if (signal?.aborted) return Promise.reject(signal.reason as Error);
  if (!watchingExit) {
    watchingExit = true;
    process.once('exit', killRunningEngines);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, onProgress ? ['-progress', 'pipe:2', '-stats_period', '0.25', ...args] : args, {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.add(child);
    if (lowPriority && child.pid) try { setPriority(child.pid, constants.priority.PRIORITY_LOW); } catch { /* It already ended, or the system refused. */ }
    let settled = false;
    let stopped: Error | undefined;
    let deadline: NodeJS.Timeout | undefined;
    const collected: Buffer[] = [];
    let collectedBytes = 0;
    let log = '';
    let partial = '';
    const furthest = new Map<string, number>();

    // Counted in ticks, not one long timer, so a computer that slept does not look like a stalled tool.
    const tick = Math.max(1, idleTimeout / idleChecks);
    let quietTicks = 0;
    let finishing = false;
    const idle = setInterval(() => {
      quietTicks += 1;
      if (quietTicks >= (finishing ? Math.max(idleChecks, finishingTimeout / tick) : idleChecks)) stop(new MediaToolError('took-too-long', 'The tool stopped responding.'));
    }, tick);

    function finish(error?: unknown) {
      if (settled) return;
      settled = true;
      clearInterval(idle);
      clearTimeout(deadline);
      running.delete(child);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve({ stdout: Buffer.concat(collected), log });
    }
    function stop(error: Error) {
      if (settled || stopped) return;
      stopped = error;
      child.kill('SIGKILL');
      deadline = setTimeout(() => finish(stopped), closeDeadline);
    }
    function abort() { stop(signal!.reason as Error); }

    function readLine(line: string) {
      if (!onProgress) { log += `${line}\n`; quietTicks = 0; return; }
      const match = /^([a-z][a-z0-9_]*)=\s*(\S*)\s*$/.exec(line);
      if (!match) { if (line.trim()) log += `${line}\n`; return; }
      // FFmpeg repeats its report while stalled, so only a figure that grew counts as progress.
      const [, name, text] = match;
      if (name === 'progress' && text === 'end') { finishing = true; quietTicks = 0; return; }
      const value = Number(text);
      if ((name !== 'out_time_us' && name !== 'frame' && name !== 'total_size') || !(value > (furthest.get(name) ?? 0))) return;
      furthest.set(name, value);
      quietTicks = 0;
      if (name === 'out_time_us' && !stopped) onProgress(value / 1e6);
    }

    child.stdout!.on('data', (chunk: Buffer) => {
      if (stopped) return;
      quietTicks = 0;
      try {
        if (stdout) { stdout(chunk); return; }
        collectedBytes += chunk.length;
        if (collectedBytes > collectLimit) throw new MediaToolError('failed', 'The tool returned too much.');
        collected.push(chunk);
      } catch (error) { stop(error as Error); }
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      const lines = (partial + chunk.toString()).split(/\r?\n|\r/);
      partial = lines.pop()!.slice(-logLimit);
      try { for (const line of lines) readLine(line); } catch (error) { stop(error as Error); }
      log = log.slice(-logLimit);
    });
    child.once('error', (cause) => finish(stopped ?? new MediaToolError(isDiskFull(cause) ? 'disk-full' : 'failed', 'The tool could not start.', { cause })));
    child.once('close', (code) => {
      if (partial) log += partial;
      if (stopped) finish(stopped);
      else if (code === 0) finish();
      else if (diskFull.test(log)) finish(new MediaToolError('disk-full', 'The disk is full.'));
      else finish(new MediaToolError('failed', log.trim().split('\n').slice(-3).join(' ').slice(-450) || 'The file could not be processed.'));
    });
    signal?.addEventListener('abort', abort, { once: true });
  });
}
