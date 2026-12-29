import type { RenderedPixels, RenderPriority, RenderRequest } from '@lumacast/photo-imaging';
import { recipeSchema } from '@lumacast/photo-model';
import type { ViewRequest } from '../../shared/desktop-api';
import type { PathChanges } from './protocol';

/** A photo can be asked for just before its path arrives over the other channel. */
const PATH_WAIT_MS = 1000;

type Waiting = { request: ViewRequest; answer: (frame: Promise<RenderedPixels> | null) => void };

/** Renders for the window. It names photos by id; only photos in the library have a path here. */
export class WindowRenders {
  private readonly paths = new Map<string, string>();
  private readonly awaited = new Set<() => void>();
  /** Busy lanes, with the newest request still waiting on each. */
  private readonly lanes = new Map<string, Waiting | null>();
  constructor(private readonly draw: (request: RenderRequest) => Promise<RenderedPixels>) {}

  know(changes: PathChanges) {
    for (const [id, path] of changes) {
      if (path === null) this.paths.delete(id);
      else this.paths.set(id, path);
    }
    for (const wake of this.awaited) wake();
  }
  /** Null when a newer request on the same lane took its place. */
  render(request: ViewRequest): Promise<RenderedPixels | null> {
    const { lane } = request;
    if (lane === undefined) return this.run(request, 'visible');
    return new Promise((answer) => {
      if (!this.lanes.has(lane)) return this.next(lane, { request, answer });
      this.lanes.get(lane)?.answer(null);
      this.lanes.set(lane, { request, answer });
    });
  }
  private next(lane: string, { request, answer }: Waiting) {
    this.lanes.set(lane, null);
    // What is only made ahead waits for the pictures on screen; for the grid, for all of them.
    const work = this.run(request, lane === 'grid-ahead' ? 'background' : lane === 'ahead' ? 'visible' : 'interactive');
    answer(work);
    void work.catch(() => {}).then(() => {
      const waiting = this.lanes.get(lane);
      if (waiting) this.next(lane, waiting);
      else this.lanes.delete(lane);
    });
  }
  private async run({ id, recipe, maxEdge, region, uncropped, histogram, maskId }: ViewRequest, priority: RenderPriority) {
    const path = this.paths.get(id) ?? (await this.arrival(id));
    return this.draw({ path, recipe: recipeSchema.parse(recipe), maxEdge, region, uncropped, histogram, maskId, priority });
  }
  private arrival(id: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.awaited.delete(look);
      };
      const look = () => {
        const path = this.paths.get(id);
        if (path === undefined) return;
        done();
        resolve(path);
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error('NOT_FOUND: photo'));
      }, PATH_WAIT_MS);
      this.awaited.add(look);
    });
  }
}
