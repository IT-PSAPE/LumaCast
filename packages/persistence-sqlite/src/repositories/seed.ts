import { makePlaylistItemReference, toPlaylistItemOwnerColumns } from '@lumacast/composition';
import { createId, nowIso } from '@lumacast/kernel';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H } from './support';

/** Named SQL statements for this module. */
const SQL = {
  countPlaylists: `SELECT COUNT(*) AS count FROM playlists`,
  insertPresentations: `INSERT INTO presentations (id, title, theme_id, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertSlides: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertSlideElements: `INSERT INTO slide_elements (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertPlaylists: `INSERT INTO playlists (id, name, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
  insertPlaylistEntries: `INSERT INTO playlist_entries (id, playlist_id, kind, presentation_id, lyric_id, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  insertOverlays: `INSERT INTO overlays (id, name, enabled, animation_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
} as const;

export interface SeedInternals {
  seedIfEmpty(): void;
}

export const seedInternals = defineMethods<SeedInternals>({
  seedIfEmpty(): void {
    const count = this.db.prepare(SQL.countPlaylists).get() as { count: number };
    if (count.count > 0) return;

    const presentationId = createId();
    const slideId = createId();
    const playlistId = createId();
    const now = nowIso();

    const tx = this.db.transaction(() => {
      this.db
        .prepare(SQL.insertPresentations)
        .run(presentationId, 'Welcome Slides', null, 0, now, now);

      this.db
        .prepare(
          SQL.insertSlides
        )
        .run(slideId, presentationId, null, 'presentation', DEFAULT_W, DEFAULT_H, '', 0, now, now);

      const titlePayload = JSON.stringify({
        text: 'Welcome to LumaCast',
        fontFamily: 'Helvetica',
        fontSize: 64,
        color: '#FFFFFF',
        alignment: 'center',
        weight: '700'
      });

      this.db
        .prepare(
          SQL.insertSlideElements
        )
        .run(createId(), slideId, 'text', 200, 430, 1520, 120, 0, 1, 10, 'content', titlePayload, null, null, now, now);

      const shapePayload = JSON.stringify({
        fillColor: '#101820CC',
        borderColor: '#FFFFFF33',
        borderWidth: 2,
        borderRadius: 12
      });

      this.db
        .prepare(
          SQL.insertSlideElements
        )
        .run(createId(), slideId, 'shape', 160, 380, 1600, 220, 0, 1, 1, 'background', shapePayload, null, null, now, now);

      this.db
        .prepare(SQL.insertPlaylists)
        .run(playlistId, 'Sunday Service', 0, now, now);

      const welcomeEntryOwner = toPlaylistItemOwnerColumns(makePlaylistItemReference('presentation', presentationId));
      this.db
        .prepare(
          SQL.insertPlaylistEntries
        )
        .run(createId(), playlistId, 'item', welcomeEntryOwner.presentationId, welcomeEntryOwner.lyricId, 0, now, now);

      const overlayId = createId();
      const overlaySlideId = `${overlayId}:slide`;
      this.db
        .prepare(
          SQL.insertOverlays
        )
        .run(
          overlayId,
          'Watermark',
          1,
          JSON.stringify({ kind: 'pulse', durationMs: 2000 }),
          0,
          now,
          now,
        );
      this.createContainerSlide(overlaySlideId, 'overlay', overlayId, DEFAULT_W, DEFAULT_H, now);
      this.db
        .prepare(
          SQL.insertSlideElements
        )
        .run(
          createId(),
          overlaySlideId,
          'text',
          1540,
          1010,
          340,
          40,
          0,
          0.65,
          999,
          'content',
          JSON.stringify({
            text: 'CAST INTERFACE',
            fontFamily: 'Helvetica',
            fontSize: 28,
            color: '#FFFFFF',
            alignment: 'right',
            weight: '600',
          }),
          null,
          null,
          now,
          now,
        );
    });

    tx();
  },
});
