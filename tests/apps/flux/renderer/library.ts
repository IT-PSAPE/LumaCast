import type {} from '../../../../apps/flux/renderer/env';
import { cropAfter, defaultAutoSettings, startingRecipe, type AppDelta, type EditRequest, type Photo, type UndoState } from '@lumacast/photo-model';
import { vi } from 'vitest';
import type { DesktopAPI } from '../../../../apps/flux/shared/desktop-api';
import { defaultPrefs } from '../../../../apps/flux/renderer/state/prefs';
import { createSession } from '../../../../apps/flux/renderer/state/session';
import { createStore, firstState } from '../../../../apps/flux/renderer/state/store';
import type { Notice } from '../../../../apps/flux/renderer/state/work';

export function photo(id: string, change: Partial<Photo> = {}): Photo {
  const day = '2026-05-01T10:00:00.000Z';
  return { id, path: `/shoot/${id}.jpg`, name: `${id}.jpg`, folder: '/shoot', format: 'jpeg', size: 1, width: 3000, height: 2000, importedAt: day, modifiedAt: day, capturedAt: `2026-05-01T10:00:0${id.charCodeAt(0) - 97}.000Z`, shootId: 'one', rating: 0, flag: null, recipe: startingRecipe(false), revision: 0, ...change };
}

/** A window on a small library held in memory. */
export async function openWindow(photos: Photo[], answers: Record<string, (args: never) => unknown> = {}) {
  const library = new Map(photos.map((one) => [one.id, one]));
  const shoots = [...new Set(photos.map(({ shootId }) => shootId))].map((id, at) => ({ id, name: id, createdAt: `2026-05-0${at + 1}`, auto: defaultAutoSettings() }));
  let version = 1;
  const history: UndoState = { undo: null, redo: null, step: null };
  const change = (id: string, next: Partial<Photo>) => { library.set(id, { ...library.get(id)!, ...next }); version++; };
  const commands: Record<string, (args: never) => unknown> = {
    get_app_delta: (): AppDelta => ({ version, full: { photos: [...library.values()] } as AppDelta['full'], upserts: [], removed: [], order: null, shoots, selection: [], jobs: [], auto: null, imports: [], history, activity: [] }),
    apply_batch_edits: ({ edits }: { edits: EditRequest[] }) => {
      for (const { id, expectedRevision } of edits) if (library.get(id)!.revision !== expectedRevision) throw new Error(`CONFLICT: ${id}`);
      for (const { id, patch } of edits) {
        const old = library.get(id)!;
        change(id, { revision: old.revision + 1, recipe: { ...old.recipe, ...patch, crop: cropAfter(patch, old.recipe, old) } });
      }
    },
    update_photos_metadata: ({ ids, ...marks }: { ids: string[] } & Partial<Photo>) => { for (const id of ids) change(id, marks); },
    look_at_import: () => ({ card: false, photos: 0, copyFolder: '/home/Pictures/LumaFlux' }),
    ...answers,
  };
  const command = vi.fn(async (name: string, args?: unknown) => {
    if (!commands[name]) throw new Error(`Not expected: ${name}`);
    return commands[name](args as never);
  });
  const store = createStore(firstState(defaultPrefs)), notices: Notice[] = [];
  const session = createSession({ store, api: { command } as unknown as DesktopAPI, notify: (notice) => notices.push(notice), dismiss: (id) => { const at = notices.findIndex((one) => one.id === id); if (at >= 0) notices.splice(at, 1); } });
  await session.refresh();
  return { store, session, notices, command, change, history, saved: (id: string) => library.get(id)!, sent: (name: string) => command.mock.calls.filter(([one]) => one === name).map(([, args]) => args) };
}
