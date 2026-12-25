// What the parts of the session share.
import type { Photo, Recipe } from '@lumacast/photo-model';
import type { DesktopAPI } from '../../shared/desktop-api';
import type { Store } from './store';

/** One with an `id` takes the place of the one before it with that id. */
export interface Notice { id?: string; title: string; description?: string; tone?: 'info' | 'success' | 'warning' | 'error'; action?: { label: string; onClick: () => void } }
export type Change = Partial<Recipe> | ((photo: Photo, recipe: Recipe) => Partial<Recipe> | null);

export interface Work {
  store: Store;
  api: DesktopAPI;
  notify: (notice: Notice) => void;
  /** Closes a notice that is no longer true. */
  dismiss: (id: string) => void;
  /** Says what went wrong, for `catch`. */
  fail: (title: string) => (error: unknown) => void;
  /** Reads what changed in the library. */
  refresh: () => Promise<void>;
  /** After the changes made before it, and before the ones made after it. */
  inTurn: <T>(work: () => Promise<T>) => Promise<T>;
}
