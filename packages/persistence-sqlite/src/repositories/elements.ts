import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeSlideElementPayload, decodeSlideElementPayloadJson } from '@lumacast/protocol';
import type { ElementCreateInput, ElementUpdateInput, SnapshotPatch } from '@lumacast/protocol';
import type { SlideElement } from '@lumacast/composition';
import { defineMethods } from './define';
import { persistedContext, resolvedInputContext, encodeOverrideKeysColumn } from './support';

/** Named SQL statements for this module. */
const SQL = {
  insertSlideElements: `INSERT INTO slide_elements
    (id, slide_id, type, x, y, width, height, rotation, opacity, z_index, layer, payload_json, source_theme_element_id, theme_override_keys_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectSlideElementsById: `SELECT * FROM slide_elements WHERE id = ?`,
  updateSlideElementsById: `UPDATE slide_elements
    SET x = ?, y = ?, width = ?, height = ?, rotation = ?, opacity = ?, z_index = ?, layer = ?, payload_json = ?, theme_override_keys_json = ?, updated_at = ?
    WHERE id = ?`,
  deleteSlideElementsById: `DELETE FROM slide_elements WHERE id = ?`,
} as const;

export interface ElementsApi {
  createElement(input: ElementCreateInput): SnapshotPatch;
  createElementsBatch(inputs: ElementCreateInput[]): SnapshotPatch;
  updateElement(input: ElementUpdateInput): SnapshotPatch;
  updateElementsBatch(inputs: ElementUpdateInput[]): SnapshotPatch;
  deleteElement(id: Id): SnapshotPatch;
  deleteElementsBatch(ids: Id[]): SnapshotPatch;
}

export const elementsApi = defineMethods<ElementsApi>({
  // ─── Elements ─────────────────────────────────────────────────────────

  createElement(input: ElementCreateInput): SnapshotPatch {
    const now = nowIso();
    const newId = input.id ?? createId();
    this.db
      .prepare(
        SQL.insertSlideElements
      )
      .run(
        newId,
        input.slideId,
        input.type,
        input.x,
        input.y,
        input.width,
        input.height,
        input.rotation ?? 0,
        input.opacity ?? 1,
        input.zIndex ?? 0,
        input.layer ?? this.inferLayer(input.type),
        JSON.stringify(input.payload),
        input.sourceThemeElementId ?? null,
        encodeOverrideKeysColumn(input.themeOverrideKeys),
        now,
        now
      );
    return this.buildPatch({ upsertSlideElementIds: [newId] });
  },

  createElementsBatch(inputs: ElementCreateInput[]): SnapshotPatch {
    if (inputs.length === 0) return this.buildPatch({});
    const now = nowIso();
    const insert = this.db.prepare(
      SQL.insertSlideElements
    );
    const newIds: Id[] = [];
    const tx = this.db.transaction((batchInputs: ElementCreateInput[]) => {
      for (const input of batchInputs) {
        const newId = input.id ?? createId();
        newIds.push(newId);
        insert.run(
          newId,
          input.slideId,
          input.type,
          input.x,
          input.y,
          input.width,
          input.height,
          input.rotation ?? 0,
          input.opacity ?? 1,
          input.zIndex ?? 0,
          input.layer ?? this.inferLayer(input.type),
          JSON.stringify(input.payload),
          input.sourceThemeElementId ?? null,
          encodeOverrideKeysColumn(input.themeOverrideKeys),
          now,
          now
        );
      }
    });
    tx(inputs);
    return this.buildPatch({ upsertSlideElementIds: newIds });
  },

  updateElement(input: ElementUpdateInput): SnapshotPatch {
    const now = nowIso();
    const existing = this.db
      .prepare(SQL.selectSlideElementsById)
      .get(input.id) as
      | {
          id: string;
          type: SlideElement['type'];
          x: number;
          y: number;
          width: number;
          height: number;
          rotation: number;
          opacity: number;
          z_index: number;
          layer: string;
          payload_json: string;
        }
      | undefined;

    if (!existing) return this.buildPatch({});

    const existingKeys = (existing as { theme_override_keys_json?: string | null }).theme_override_keys_json ?? null;
    this.db
      .prepare(
        SQL.updateSlideElementsById
      )
      .run(
        input.x ?? existing.x,
        input.y ?? existing.y,
        input.width ?? existing.width,
        input.height ?? existing.height,
        input.rotation ?? existing.rotation,
        input.opacity ?? existing.opacity,
        input.zIndex ?? existing.z_index,
        input.layer ?? existing.layer,
        // A replacement payload is validated against the variant the *existing
        // row* declares (issue #224). The IPC codec structurally cannot do this
        // — an update does not carry `type`, and that discriminant lives only
        // here — so this is the first layer that can resolve the variant.
        JSON.stringify(
          input.payload
            ? decodeSlideElementPayload(
              input.payload,
              existing.type,
              resolvedInputContext('updateElement', `slide_elements.${existing.id}.payload`),
            )
            : decodeSlideElementPayloadJson(existing.payload_json, existing.type, persistedContext('updateElement', `slide_elements.${existing.id}.payload_json`)),
        ),
        // `themeOverrideKeys: undefined` preserves the stored keys; null or an
        // array overwrites (an array that normalizes to nothing clears).
        input.themeOverrideKeys === undefined ? existingKeys : encodeOverrideKeysColumn(input.themeOverrideKeys),
        now,
        input.id
      );

    return this.buildPatch({ upsertSlideElementIds: [input.id] });
  },

  updateElementsBatch(inputs: ElementUpdateInput[]): SnapshotPatch {
    if (inputs.length === 0) return this.buildPatch({});
    const selectExisting = this.db.prepare(SQL.selectSlideElementsById);
    const update = this.db.prepare(
      SQL.updateSlideElementsById
    );
    const updatedIds: Id[] = [];
    const tx = this.db.transaction((batchInputs: ElementUpdateInput[]) => {
      for (const input of batchInputs) {
        const existing = selectExisting.get(input.id) as
          | {
              id: string;
              type: SlideElement['type'];
              x: number;
              y: number;
              width: number;
              height: number;
              rotation: number;
              opacity: number;
              z_index: number;
              layer: string;
              payload_json: string;
            }
          | undefined;
        if (!existing) throw new Error(`Slide element not found: ${input.id}`);
        const batchExistingKeys = (existing as { theme_override_keys_json?: string | null }).theme_override_keys_json ?? null;
        update.run(
          input.x ?? existing.x,
          input.y ?? existing.y,
          input.width ?? existing.width,
          input.height ?? existing.height,
          input.rotation ?? existing.rotation,
          input.opacity ?? existing.opacity,
          input.zIndex ?? existing.z_index,
          input.layer ?? existing.layer,
          // See updateElement: the replacement payload is validated against the
          // variant the existing row declares (issue #224). This runs inside
          // the batch transaction, so one mismatched payload rolls the whole
          // batch back rather than applying a partial update.
          JSON.stringify(
            input.payload
              ? decodeSlideElementPayload(
                input.payload,
                existing.type,
                resolvedInputContext('updateElementsBatch', `slide_elements.${existing.id}.payload`),
              )
              : decodeSlideElementPayloadJson(existing.payload_json, existing.type, persistedContext('updateElementsBatch', `slide_elements.${existing.id}.payload_json`)),
          ),
          input.themeOverrideKeys === undefined ? batchExistingKeys : encodeOverrideKeysColumn(input.themeOverrideKeys),
          nowIso(),
          input.id
        );
        updatedIds.push(input.id);
      }
    });
    tx(inputs);
    return this.buildPatch({ upsertSlideElementIds: updatedIds });
  },

  deleteElement(id: Id): SnapshotPatch {
    this.db.prepare(SQL.deleteSlideElementsById).run(id);
    return this.buildPatch({ deletedSlideElementIds: [id] });
  },

  deleteElementsBatch(ids: Id[]): SnapshotPatch {
    if (ids.length === 0) return this.buildPatch({});
    const del = this.db.prepare(SQL.deleteSlideElementsById);
    const tx = this.db.transaction((batchIds: Id[]) => {
      for (const id of batchIds) del.run(id);
    });
    tx(ids);
    return this.buildPatch({ deletedSlideElementIds: [...ids] });
  },
});
