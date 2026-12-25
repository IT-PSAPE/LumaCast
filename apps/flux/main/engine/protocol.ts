import type { PhotoEngine } from '@lumacast/photo-imaging';

// What passes between the main process, the window and the process the engine
// runs in. Pixels go straight from there to the window; main only introduces them.

export type EngineMethod = Exclude<keyof PhotoEngine, 'close'>;
/** The library's photos: where the original of each id is. Null takes one away. */
export type PathChanges = [id: string, path: string | null][];
export type MainToHost =
  | { type: 'call'; call: number; method: EngineMethod; args: unknown[] }
  | { type: 'paths'; changes: PathChanges }
  /** Carries the window's port. A new one replaces the old. */
  | { type: 'window' };
export type HostToMain =
  | { type: 'ready' }
  /** It holds too much memory and should be replaced once it has finished. */
  | { type: 'full' }
  | { type: 'answer'; call: number; value?: unknown; error?: { message: string; code?: string } };
