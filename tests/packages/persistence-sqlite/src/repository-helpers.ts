import { vi } from 'vitest';
import type { Id } from '@lumacast/kernel';
import type { ItemType, SlideElement } from '@lumacast/composition';
import type { CastRepository } from '../../../../packages/persistence-sqlite/src/store';
import { repositoryDatabase } from '../../../../packages/persistence-sqlite/src/test-support';

/** Makes the `occurrence`-th `db.prepare` whose SQL contains `match` throw; the returned function restores it. */
export function failOnPrepare(target: CastRepository, match: string, occurrence = 1): () => void {
  const db = repositoryDatabase(target);
  const original = db.prepare.bind(db);
  let seen = 0;
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    if (sql.includes(match)) {
      seen += 1;
      if (seen === occurrence) {
        throw new Error(`forced failure: ${match} #${occurrence}`);
      }
    }
    return original(sql);
  });
  return () => spy.mockRestore();
}

export function makeElement(id: Id, text: string, zIndex = 1): SlideElement {
  const now = new Date().toISOString();
  return {
    id,
    slideId: '',
    type: 'text',
    x: 0,
    y: 0,
    width: 100,
    height: 20,
    rotation: 0,
    opacity: 1,
    zIndex,
    layer: 'content',
    payload: {
      text,
      fontFamily: 'Avenir Next',
      fontSize: 48,
      color: '#FFFFFF',
      alignment: 'left',
      weight: '400',
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createItem(repo: CastRepository, type: ItemType, title: string): Id {
  return repo.createItem({ type, title }).itemId;
}

export function createPlaylist(repo: CastRepository, name: string): Id {
  const playlist = repo.createPlaylist(name).upserts.playlists?.[0];
  if (!playlist) throw new Error('createPlaylist returned no playlist');
  return playlist.id;
}
