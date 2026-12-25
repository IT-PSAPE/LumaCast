import type { PhotoEngine } from '@lumacast/photo-imaging';
import type { EngineMethod, HostToMain, MainToHost, PathChanges } from './protocol';

/** The parts of Electron's UtilityProcess and message ports used here. */
export type EngineHost = {
  postMessage(message: MainToHost, transfer?: never[]): void;
  on(event: 'message', listener: (message: HostToMain) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
};
type Call = { host?: EngineHost; method: EngineMethod; args: unknown[]; resolve: (value: never) => void; reject: (error: Error) => void };

/**
 * The engine as the main process sees it. When the host goes down with work
 * under way, that work is tried once more, one piece at a time, so only the
 * piece that did it fails.
 */
export class EngineClient {
  private host: EngineHost | undefined;
  private ready = false;
  private closed = false;
  private calls = 0;
  private readonly running = new Map<number, Call>();
  /** Was running when the host went down. */
  private suspects: Call[] = [];
  private suspect: number | undefined;
  /** Waits until the suspects are done. */
  private held: Call[] = [];
  private paths = new Map<string, string>();
  readonly engine: PhotoEngine;

  constructor(
    private readonly start: () => EngineHost,
    /** A new host needs a new connection to the window. */
    private readonly onStart: () => void = () => {},
  ) {
    const call = (method: EngineMethod) => (...args: unknown[]) => this.call(method, args) as never;
    this.engine = {
      inspect: call('inspect'), embeddedPreview: call('embeddedPreview'), render: call('render'), encode: call('encode'), measure: call('measure'),
      stats: call('stats'), autoLight: call('autoLight'), whiteBalance: call('whiteBalance'), healSource: call('healSource'),
      preload: (path) => void this.call('preload', [path]).catch(() => {}),
      close: async () => this.close(),
    };
    this.launch();
  }

  private launch() {
    const host = this.start();
    this.host = host;
    this.ready = false;
    host.on('message', (message) => {
      if (message.type === 'ready') this.ready ||= this.host === host;
      else if (message.type === 'answer') this.settle(message);
      else if (this.host === host && !this.closed) this.launch();
      // A replaced host leaves when its last work is done.
      if (this.host !== host && !this.workOf(host).length) host.kill();
    });
    host.on('exit', (code) => this.wentDown(host, code));
    if (this.paths.size) host.postMessage({ type: 'paths', changes: [...this.paths] });
    this.onStart();
  }
  private call(method: EngineMethod, args: unknown[]): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('LumaFlux is closing'));
    return new Promise((resolve, reject) => {
      const call: Call = { method, args, resolve, reject };
      if (this.suspect === undefined) this.send(call);
      else this.held.push(call);
    });
  }
  private send(call: Call): number {
    if (!this.host) this.launch();
    const number = ++this.calls;
    call.host = this.host;
    this.running.set(number, call);
    this.host!.postMessage({ type: 'call', call: number, method: call.method, args: call.args });
    return number;
  }
  private settle({ call: number, value, error }: Extract<HostToMain, { type: 'answer' }>) {
    const call = this.running.get(number);
    if (!call) return;
    this.running.delete(number);
    if (error) call.reject(Object.assign(new Error(error.message), error.code && { code: error.code }));
    else call.resolve(value as never);
    if (number === this.suspect) this.nextSuspect();
  }
  private nextSuspect() {
    const next = this.suspects.shift();
    this.suspect = next && this.send(next);
    if (!next) for (const call of this.held.splice(0)) this.send(call);
  }
  private workOf(host: EngineHost) {
    return [...this.running].filter(([, call]) => call.host === host);
  }
  private wentDown(host: EngineHost, code: number) {
    const lost = this.workOf(host).map(([number, call]) => {
      this.running.delete(number);
      return call;
    });
    if (this.host !== host) {
      // It had already been replaced; what it left goes to the new one.
      for (const call of lost) this.send(call);
      return;
    }
    this.host = undefined;
    if (this.closed) return;
    if (!this.ready) {
      // It never got going, so trying again now would not help.
      const error = new Error(`The photo engine could not start (${code})`);
      for (const call of [...lost, ...this.suspects.splice(0), ...this.held.splice(0)]) call.reject(error);
      this.suspect = undefined;
      return;
    }
    if (this.suspect !== undefined) for (const call of lost.splice(0)) call.reject(new Error('This photo could not be processed'));
    this.suspects.push(...lost);
    this.launch();
    this.nextSuspect();
  }

  /** Keeps the host's list of photos the same as the library's. */
  setPaths(photos: Iterable<{ id: string; path: string }>) {
    const next = new Map<string, string>();
    const changes: PathChanges = [];
    for (const { id, path } of photos) {
      next.set(id, path);
      if (this.paths.get(id) !== path) changes.push([id, path]);
    }
    for (const id of this.paths.keys()) if (!next.has(id)) changes.push([id, null]);
    this.paths = next;
    if (changes.length) this.host?.postMessage({ type: 'paths', changes });
  }
  /** Gives the host its end of a channel to the window. */
  connectWindow(port: unknown) {
    this.host?.postMessage({ type: 'window' }, [port as never]);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    const error = new Error('LumaFlux is closing');
    for (const call of [...this.running.values(), ...this.suspects, ...this.held]) call.reject(error);
    this.running.clear();
    this.host?.kill();
  }
}
