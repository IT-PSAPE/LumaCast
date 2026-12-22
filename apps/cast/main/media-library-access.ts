import { AsyncLocalStorage } from 'node:async_hooks';

/** Coordinates library reclamation with persistence and copies awaiting a commit. */
export class MediaLibraryAccess {
  private readers = 0;
  private writer = false;
  private readonly queue: Array<{ exclusive: boolean; start: () => void }> = [];
  private readonly originalRepositories = new WeakMap<object, object>();

  /** All repository calls must pass through the same gate as reclamation. */
  coordinateRepository<T extends object>(repository: T): T {
    // The persistence proxy defines nonconfigurable methods on its instance.
    // A separate proxy target lets us wrap those methods without violating
    // JavaScript's invariants for nonconfigurable properties.
    const coordinated = new Proxy({} as T, {
      get: (_target, key) => {
        const value: unknown = Reflect.get(repository, key, repository);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => this.shared(() => Reflect.apply(value, repository, args) as Promise<unknown>);
      },
    });
    this.originalRepositories.set(coordinated, repository);
    return coordinated;
  }

  /** Keep copies and their database commits together. Use the supplied repository inside the operation. */
  withRepository<T extends object, R>(repository: T, operation: (original: T) => Promise<R>): Promise<R> {
    const original = this.originalRepository(repository);
    return this.shared(() => operation(original));
  }

  /** No copy or persistence operation can overlap the reference scan and deletion. */
  exclusive<R>(operation: () => Promise<R>): Promise<R> {
    return this.acquire(true, operation);
  }

  originalRepository<T extends object>(repository: T): T {
    return (this.originalRepositories.get(repository) ?? repository) as T;
  }

  private shared<R>(operation: () => Promise<R>): Promise<R> {
    return this.acquire(false, operation);
  }

  private acquire<R>(exclusive: boolean, operation: () => Promise<R>): Promise<R> {
    // Whoever releases the gate starts what waits for it, but the work belongs to whoever asked.
    const work = AsyncLocalStorage.bind(operation);
    return new Promise<R>((resolve, reject) => {
      this.queue.push({
        exclusive,
        start: () => {
          if (exclusive) this.writer = true;
          else this.readers += 1;
          const release = () => {
            if (exclusive) this.writer = false;
            else this.readers -= 1;
            this.drain();
          };
          Promise.resolve().then(work).then(
            (result) => { release(); resolve(result); },
            (error: unknown) => { release(); reject(error); },
          );
        },
      });
      this.drain();
    });
  }

  private drain(): void {
    if (this.writer) return;
    while (this.queue.length) {
      const next = this.queue[0];
      if (next.exclusive && this.readers > 0) return;
      this.queue.shift();
      next.start();
      if (next.exclusive) return;
    }
  }
}
