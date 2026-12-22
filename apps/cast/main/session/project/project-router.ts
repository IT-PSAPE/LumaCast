import { AsyncLocalStorage } from 'node:async_hooks';
import { PERSISTENCE_METHODS, type PersistenceMethodName, type PersistenceServiceLike } from '../../persistence/persistence-protocol';
import { callRepository, type ActiveProject } from './hosted-project';
import { isWriteOperation } from './operations';

/** Refuses a call because of which project is open. Nothing was read or written. */
export class ProjectChangedError extends Error {
  constructor() {
    super('The project has just changed. Nothing was saved. Try again.');
  }
}

/** Who a repository call is made for. A project is told apart by its database. */
export interface ProjectCaller {
  /** What the caller was looking at when it asked, or null when it was not looking at any project. */
  readonly project: PersistenceServiceLike | null;
  /** The database that is about to answer. */
  onCall?(project: PersistenceServiceLike): void;
}

/**
 * Stands between everything that uses the repository and the database that answers.
 * `repository` is handed out once and stays the same object; `activate` changes what is beneath it.
 * Between two projects none is open, and calls are refused.
 */
export class ProjectRouter {
  /** For the window and the assistant: refuses what was meant for another project than the open one. */
  readonly repository: PersistenceServiceLike;
  /** For background work on whichever project is open. It has to stop before the project changes. */
  readonly background: PersistenceServiceLike;
  /** What the main window shows. Calls that say nothing about their caller are held to it. */
  windowProject: () => PersistenceServiceLike | null = () => null;
  /** Stop work requested for the previous database, including approvals still on screen. */
  onProjectChange?: () => void;
  readonly #library: ActiveProject;
  readonly #callers = new AsyncLocalStorage<ProjectCaller>();
  #active: ActiveProject | null;
  #waiting: Array<() => void> = [];

  constructor(readonly library: PersistenceServiceLike) {
    this.#library = { base: library, call: (operation, args) => callRepository(library, operation, args) };
    this.#active = this.#library;
    this.repository = this.#facade((operation) => this.#checked(operation));
    this.background = this.#facade(() => this.#opened());
  }

  /** The database in use, without a session's rules around it. */
  get base(): PersistenceServiceLike {
    return (this.#active ?? this.#library).base;
  }

  get isLibrary(): boolean {
    return this.#active === this.#library;
  }

  get isOpen(): boolean {
    return this.#active !== null;
  }

  /** Without a project, back to this machine's own library. */
  activate(project: ActiveProject | null): void {
    const previous = this.#active;
    this.#active = project ?? this.#library;
    if (previous?.base !== this.#active.base) this.onProjectChange?.();
    for (const resolve of this.#waiting.splice(0)) resolve();
  }

  /** Until the next `activate`, no project is open. */
  close(): void {
    if (!this.#active) return;
    this.#active = null;
    this.onProjectChange?.();
  }

  async whenOpen(): Promise<void> {
    while (!this.#active) await new Promise<void>((resolve) => this.#waiting.push(resolve));
  }

  /** Runs `work` with every repository call in it made for `caller`, however late it comes. */
  callAs<T>(caller: ProjectCaller, work: () => T): T {
    return this.#callers.run(caller, work);
  }

  #facade(active: (operation: PersistenceMethodName) => ActiveProject): PersistenceServiceLike {
    return Object.fromEntries(PERSISTENCE_METHODS.map((operation: PersistenceMethodName) => (
      [operation, async (...args: unknown[]) => active(operation).call(operation, args)]
    ))) as unknown as PersistenceServiceLike;
  }

  #opened(): ActiveProject {
    if (!this.#active) throw new ProjectChangedError();
    return this.#active;
  }

  #checked(operation: PersistenceMethodName): ActiveProject {
    const active = this.#opened();
    const caller = this.#callers.getStore();
    const expected = caller ? caller.project : isWriteOperation(operation) ? this.windowProject() : null;
    if (expected && expected !== active.base) throw new ProjectChangedError();
    caller?.onCall?.(active.base);
    return active;
  }
}
