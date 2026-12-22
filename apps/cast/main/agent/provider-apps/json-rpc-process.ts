import type { ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import { endProcess } from './app-command';

export interface RpcNotification {
  method: string;
  params: Record<string, unknown>;
}

interface RpcMessage {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string };
}

/** The app stopped before it answered. */
export class RpcProcessExit extends Error {}

/** JSON-RPC over a child process's stdin and stdout, one message per line. */
export class JsonRpcProcess {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private ended = false;

  constructor(
    private readonly child: ChildProcess,
    private readonly handlers: {
      onNotification: (notification: RpcNotification) => void;
      /** Answers what the app asks of LumaCast. `undefined` refuses it. */
      onRequest: (method: string) => unknown;
      onExit: () => void;
    },
  ) {
    if (!child.stdout || !child.stdin) throw new Error('The process has no pipes.');
    // Writing to a process that just exited reports here as well as through `close`.
    child.stdin.on('error', () => {});
    child.on('error', () => this.end());
    // `close` rather than `exit`: output can still be waiting to be read.
    child.on('close', () => this.end());
    readline.createInterface({ input: child.stdout }).on('line', (line) => this.receive(line));
  }

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.ended) return Promise.reject(new RpcProcessExit('The app stopped unexpectedly.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (result) => resolve(result as T), reject });
      this.send({ id, method, params });
    });
  }

  notify(method: string): void {
    this.send({ method });
  }

  close(now = false): void {
    endProcess(this.child, now);
  }

  private send(message: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      return;
    }
    if (message.method !== undefined && message.id !== undefined) {
      const result = this.handlers.onRequest(message.method);
      this.send(result === undefined ? { id: message.id, error: { code: -32601, message: 'Not available in LumaCast.' } } : { id: message.id, result });
      return;
    }
    if (message.method !== undefined) {
      this.handlers.onNotification({ method: message.method, params: message.params ?? {} });
      return;
    }
    const waiting = this.pending.get(message.id as number);
    if (!waiting) return;
    this.pending.delete(message.id as number);
    if (message.error) waiting.reject(new Error(message.error.message ?? 'The app refused the request.'));
    else waiting.resolve(message.result);
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    for (const { reject } of this.pending.values()) reject(new RpcProcessExit('The app stopped unexpectedly.'));
    this.pending.clear();
    this.handlers.onExit();
  }
}
