/** Lets a set number of jobs run at once; the rest wait in order. */
export class Lane {
  private free: number;
  private readonly waiting: (() => void)[] = [];

  constructor(width: number) { this.free = width; }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.free > 0) this.free -= 1;
    else await this.wait(signal);
    try { return await work(); }
    finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    }
  }

  private wait(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const start = () => { signal?.removeEventListener('abort', leave); resolve(); };
      const leave = () => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(signal!.reason as Error);
      };
      this.waiting.push(start);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }
}

/** Keeps finished results up to a size, dropping the ones unused longest. Two asks for one key share the work. */
export class Cache {
  private readonly entries = new Map<string, { result: Promise<unknown>; bytes: number }>();
  private bytes = 0;

  constructor(private readonly limit: number) {}

  get<T>(key: string, make: () => Promise<T>, sizeOf: (value: T) => number): Promise<T> {
    const known = this.entries.get(key);
    if (known) {
      this.entries.delete(key);
      this.entries.set(key, known);
      return known.result as Promise<T>;
    }
    const entry = { result: make(), bytes: 0 };
    this.entries.set(key, entry);
    entry.result.then((value) => {
      if (this.entries.get(key) !== entry) return;
      entry.bytes = sizeOf(value);
      this.bytes += entry.bytes;
      this.trim(key);
    }, () => { if (this.entries.get(key) === entry) this.entries.delete(key); });
    return entry.result;
  }

  /** What is there or on its way. */
  peek<T>(key: string): Promise<T> | undefined { return this.entries.get(key)?.result as Promise<T> | undefined; }

  drop(prefix: string) {
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) continue;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }

  private trim(newest: string) {
    for (const [key, entry] of this.entries) {
      if (this.bytes <= this.limit) return;
      if (key === newest || !entry.bytes) continue;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }
}
