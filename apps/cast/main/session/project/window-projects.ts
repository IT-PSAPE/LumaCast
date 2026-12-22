import type { WebContents } from 'electron';
import type { PersistenceServiceLike } from '../../persistence/persistence-protocol';
import { ProjectChangedError, type ProjectRouter } from './project-router';

/** What one loaded page shows, followed from what it has answered and read so far. */
interface Page {
  /** The project on screen, or null for a page that has not read one yet. */
  shown: PersistenceServiceLike | null;
  /** The project it will show once it has dealt with everything sent to it. */
  expected: PersistenceServiceLike | null;
  /** It knows this machine's own library is open again, and shows the old project until it has read that. */
  rereading: boolean;
  /** Bumped by each answer, so a read that began before one says nothing about what came after. */
  answers: number;
  readonly announced: Map<number, PersistenceServiceLike>;
}

const newPage = (): Page => ({ shown: null, expected: null, rereading: false, answers: 0, announced: new Map() });

/**
 * Follows which project each window shows. A window hears of a change a little after it happened, and
 * what it sent before that was meant for the project before. Its messages arrive in the order it sent
 * them, so its answer to a change separates the two.
 */
export class WindowProjects {
  readonly #router: ProjectRouter;
  readonly #pages = new WeakMap<WebContents, { page: Page }>();
  #lastChange = 0;

  constructor(router: ProjectRouter, getMainWindow: () => { webContents: WebContents; isDestroyed(): boolean } | null) {
    this.#router = router;
    router.windowProject = () => {
      const window = getMainWindow();
      return window && !window.isDestroyed() ? this.#pages.get(window.webContents)?.page.shown ?? null : null;
    };
  }

  /** Runs one request from a window. What it reads and writes has to be in the project the window showed when it asked. */
  run<T>(contents: WebContents, operation: string, work: () => T | Promise<T>): T | Promise<T> {
    const page = this.#page(contents);
    return operation === 'getSnapshot' ? this.#read(page, work) : this.#router.callAs({ project: page.shown }, work);
  }

  /** The number this window has to answer with when it hears of the open project, or undefined when that is no news to it. */
  announce(contents: WebContents): number | undefined {
    const { base, isLibrary, isOpen } = this.#router;
    const page = this.#page(contents);
    if (!isOpen || page.expected === base || (isLibrary && page.expected === null)) return undefined;
    this.#lastChange += 1;
    page.expected = base;
    page.announced.set(this.#lastChange, base);
    return this.#lastChange;
  }

  /** A page that has gone may still have an answer under way. The next page does not know the number. */
  answer(contents: WebContents, change: unknown): void {
    const page = this.#page(contents);
    const project = typeof change === 'number' ? page.announced.get(change) : undefined;
    if (!project) return;
    for (const number of page.announced.keys()) if (number <= (change as number)) page.announced.delete(number);
    page.answers += 1;
    // A session's project comes with the news of it. This machine's own library still has to be read.
    page.rereading = project === this.#router.library && page.shown !== null && page.shown !== project;
    if (!page.rereading) page.shown = project;
  }

  /** The whole project may be read at any time: the window replaces what it shows with it. */
  async #read<T>(page: Page, work: () => T | Promise<T>): Promise<T> {
    const { answers, rereading } = page;
    let answeredBy: PersistenceServiceLike | null = null;
    const onCall = (project: PersistenceServiceLike): void => {
      answeredBy = project;
      if (page.shown === null) page.shown = page.expected = project;
    };
    for (;;) {
      await this.#router.whenOpen();
      try {
        const result = await this.#router.callAs({ project: null, onCall }, work);
        if (rereading && page.answers === answers) {
          page.shown = answeredBy;
          page.rereading = false;
        }
        return result;
      } catch (error) {
        if (!(error instanceof ProjectChangedError)) throw error;
      }
    }
  }

  #page(contents: WebContents): Page {
    const known = this.#pages.get(contents);
    if (known) return known.page;
    const entry = { page: newPage() };
    this.#pages.set(contents, entry);
    // A page loaded afresh shows nothing until it has read the open project.
    const startOver = (): void => { entry.page = newPage(); };
    contents.on('did-navigate', startOver);
    contents.on('render-process-gone', startOver);
    return entry.page;
  }
}
