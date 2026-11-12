import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeCuePayloadJson, decodePlaybackSchedule, buildAudioSyncScheduleId, buildSlideTimingScheduleId } from '@lumacast/protocol';
import type { CueCreateInput, CueUpdateInput, MacroCreateInput, MacroUpdateInput, TriggerBindingCreateInput, SnapshotPatch } from '@lumacast/protocol';
import type { ItemRef } from '@lumacast/composition';
import type { Cue, CueFailurePolicy, CueKind, Macro, MacroCue, OnScopeExit, PlaybackSchedule, ScopeLevel, TriggerBinding, TriggerBindingTargetType, TriggerType } from '@lumacast/automation';
import { defineMethods } from './define';
import { chunkValues, parseJson, persistedContext, resolvedInputContext, normalizeDelayMs } from './support';

/** Named SQL statements for this module. */
const SQL = {
  selectCues: `SELECT id, kind, payload_json, failure_policy, created_at, updated_at
    FROM cues
    ORDER BY updated_at DESC, created_at DESC, id ASC`,
  insertCues: `INSERT INTO cues (id, kind, payload_json, failure_policy, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`,
  selectCuesById: `SELECT id, kind, payload_json, failure_policy FROM cues WHERE id = ?`,
  updateCuesById: `UPDATE cues
    SET kind = ?, payload_json = ?, failure_policy = ?, updated_at = ?
    WHERE id = ?`,
  selectActionStepsByCueId: `SELECT DISTINCT action_id FROM action_steps WHERE cue_id = ?`,
  selectIdFromCuesById: `SELECT id FROM cues WHERE id = ?`,
  selectIdFromTriggerBindingsByTargetTypeAndTargetId: `SELECT id FROM trigger_bindings WHERE target_type = 'cue' AND target_id = ?`,
  deleteActionStepsByCueId: `DELETE FROM action_steps WHERE cue_id = ?`,
  deleteTriggerBindingsByTargetTypeAndTargetId: `DELETE FROM trigger_bindings WHERE target_type = 'cue' AND target_id = ?`,
  deleteCuesById: `DELETE FROM cues WHERE id = ?`,
  selectActions: `SELECT id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, order_index, created_at, updated_at
    FROM actions ORDER BY order_index ASC, created_at ASC, id ASC`,
  insertActions: `INSERT INTO actions
    (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertActionSteps: `INSERT INTO action_steps
    (id, action_id, cue_id, kind, order_index, payload_json, failure_policy, delay_before_ms, delay_after_ms, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectActionsById: `SELECT id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count FROM actions WHERE id = ?`,
  updateActionsById: `UPDATE actions
    SET name = ?, description = ?, scope_level = ?, on_scope_exit = ?, loop_enabled = ?, loop_count = ?, updated_at = ?
    WHERE id = ?`,
  deleteActionStepsByActionId: `DELETE FROM action_steps WHERE action_id = ?`,
  selectIdFromActionsById: `SELECT id FROM actions WHERE id = ?`,
  selectIdFromTriggerBindingsByTargetTypeAndTargetId2: `SELECT id FROM trigger_bindings WHERE target_type = 'macro' AND target_id = ?`,
  deleteActionsById: `DELETE FROM actions WHERE id = ?`,
  deleteTriggerBindingsByTargetTypeAndTargetId2: `DELETE FROM trigger_bindings WHERE target_type = 'macro' AND target_id = ?`,
  selectTriggerBindings: `SELECT id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at
    FROM trigger_bindings
    ORDER BY created_at ASC, id ASC`,
  insertTriggerBindings: `INSERT INTO trigger_bindings
    (id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  deleteTriggerBindingsById: `DELETE FROM trigger_bindings WHERE id = ?`,
  selectPlaybackSchedules: `SELECT id, item_ref_json, enabled, kind, steps_json, audio_asset_id, markers_json, created_at, updated_at
    FROM playback_schedules
    ORDER BY created_at ASC, id ASC`,
  selectCreatedAtFromPlaybackSchedulesById: `SELECT created_at FROM playback_schedules WHERE id = ?`,
  upsertPlaybackSchedules: `INSERT INTO playback_schedules
     (id, item_ref_json, enabled, kind, steps_json, audio_asset_id, markers_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      item_ref_json = excluded.item_ref_json,
      enabled = excluded.enabled,
      kind = excluded.kind,
      steps_json = excluded.steps_json,
      audio_asset_id = excluded.audio_asset_id,
      markers_json = excluded.markers_json,
      updated_at = excluded.updated_at`,
  deletePlaybackSchedulesById: `DELETE FROM playback_schedules WHERE id = ?`,
  selectPresentationIdAndLyricIdFromSlidesById: `SELECT presentation_id, lyric_id FROM slides WHERE id = ?`,
  selectIdFromAudioAssetsById: `SELECT id FROM audio_assets WHERE id = ?`,
  selectIdAndItemRefJsonFromPlaybackSchedulesByKindAndEnabledAndId: `SELECT id, item_ref_json FROM playback_schedules
    WHERE kind = 'slide-timing' AND enabled = 1 AND id != ?`,
  updatePlaybackSchedulesById: `UPDATE playback_schedules SET enabled = 0, updated_at = ? WHERE id = ?`,
  selectIdFromPlaybackSchedulesByKindAndEnabledAndAudioAssetId: `SELECT id FROM playback_schedules
    WHERE kind = 'audio-sync' AND enabled = 1 AND audio_asset_id = ? AND id != ?`,
  selectCuesById2: `SELECT id, kind, payload_json, failure_policy, created_at, updated_at
    FROM cues WHERE id = ?`,
  upsertCues: `INSERT INTO cues (id, kind, payload_json, failure_policy, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      payload_json = excluded.payload_json,
      failure_policy = excluded.failure_policy,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
  upsertActions: `INSERT INTO actions (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      scope_level = excluded.scope_level,
      on_scope_exit = excluded.on_scope_exit,
      loop_enabled = excluded.loop_enabled,
      loop_count = excluded.loop_count,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
  upsertTriggerBindings: `INSERT INTO trigger_bindings (id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      trigger_type = excluded.trigger_type,
      source_id = excluded.source_id,
      target_type = excluded.target_type,
      target_id = excluded.target_id,
      config_json = excluded.config_json,
      enabled = excluded.enabled,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
} as const;

interface PlaybackScheduleRow {
  id: string;
  item_ref_json: string | null;
  enabled: number;
  kind: string;
  steps_json: string | null;
  audio_asset_id: string | null;
  markers_json: string | null;
  created_at: string;
  updated_at: string;
}

const normalizeLoopCount = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed);
};

export interface AutomationApi {
  listCues(): Cue[];
  createCue(input: CueCreateInput): SnapshotPatch;
  updateCue(input: CueUpdateInput): SnapshotPatch;
  deleteCue(id: Id): SnapshotPatch;
  listMacros(): Macro[];
  createMacro(input: MacroCreateInput): SnapshotPatch;
  updateMacro(input: MacroUpdateInput): SnapshotPatch;
  deleteMacro(id: Id): SnapshotPatch;
  /** Absolute-position reorder of the macro list (v28 `order_index`). */
  setMacroOrder(macroId: Id, newOrder: number): SnapshotPatch;
  listTriggerBindings(): TriggerBinding[];
  createTriggerBinding(input: TriggerBindingCreateInput): SnapshotPatch;
  deleteTriggerBinding(id: Id): SnapshotPatch;
  listPlaybackSchedules(): PlaybackSchedule[];
  savePlaybackSchedule(schedule: PlaybackSchedule): SnapshotPatch;
  deletePlaybackSchedule(id: Id): SnapshotPatch;
}

export interface AutomationInternals {
  readPlaybackScheduleRow(row: PlaybackScheduleRow, operation: string): PlaybackSchedule;
  getPlaybackSchedulesByIds(ids: Id[]): PlaybackSchedule[];
  assertPlaybackScheduleSaveable(schedule: PlaybackSchedule): void;
  assertPlaybackScheduleItemExists(itemRef: ItemRef): void;
  assertPlaybackScheduleSlideOwned(slideId: Id, itemRef: ItemRef): void;
  assertPlaybackScheduleAudioAsset(audioAssetId: Id): void;
  disableConflictingPlaybackSchedules(saved: PlaybackSchedule, now: string): Id[];
  getCue(cueId: Id): Cue;
  getMacroCuesByMacroIds(macroIds: Id[]): Map<Id, MacroCue[]>;
  getCuesByIds(ids: Id[]): Cue[];
  getMacrosByIds(ids: Id[]): Macro[];
  getTriggerBindingsByIds(ids: Id[]): TriggerBinding[];
  upsertCueRows(rows: readonly Cue[] | undefined): void;
  upsertMacroRows(rows: readonly Macro[] | undefined): void;
  upsertTriggerBindingRows(rows: readonly TriggerBinding[] | undefined): void;
  upsertPlaybackScheduleRows(rows: readonly PlaybackSchedule[] | undefined): void;
}

export const automationApi = defineMethods<AutomationApi>({
  listCues(): Cue[] {
    const rows = this.db.prepare(
      SQL.selectCues
    ).all() as Array<{
      id: string;
      kind: string;
      payload_json: string;
      failure_policy: string;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as CueKind,
      payload: decodeCuePayloadJson(row.payload_json, persistedContext('listCues', `cues.${row.id}.payload_json`)),
      failurePolicy: row.failure_policy as CueFailurePolicy,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  createCue(input: CueCreateInput): SnapshotPatch {
    const now = nowIso();
    const cueId = createId();
    this.db.prepare(
      SQL.insertCues
    ).run(
      cueId,
      input.kind,
      JSON.stringify(input.payload),
      input.failurePolicy ?? 'continue',
      now,
      now,
    );
    return this.buildPatch({ upsertCueIds: [cueId] });
  },

  updateCue(input: CueUpdateInput): SnapshotPatch {
    const existing = this.db.prepare(
      SQL.selectCuesById
    ).get(input.id) as {
      id: string;
      kind: string;
      payload_json: string;
      failure_policy: string;
    } | undefined;
    if (!existing) {
      throw new Error(`Cue not found: ${input.id}`);
    }

    const kind = input.kind ?? existing.kind as CueKind;
    const payload = input.payload ?? decodeCuePayloadJson(existing.payload_json, persistedContext('updateCue', `cues.${existing.id}.payload_json`));
    const failurePolicy = input.failurePolicy ?? existing.failure_policy as CueFailurePolicy;
    this.db.prepare(
      SQL.updateCuesById
    ).run(
      kind,
      JSON.stringify(payload),
      failurePolicy,
      nowIso(),
      input.id,
    );
    // A cue's kind/payload is embedded in action_steps as a denormalized
    // copy; macros that reference it need to refresh their rows too.
    const affectedMacroIds = this.db.prepare(
      SQL.selectActionStepsByCueId
    ).all(input.id) as Array<{ action_id: string }>;
    return this.buildPatch({
      upsertCueIds: [input.id],
      upsertMacroIds: affectedMacroIds.map((row) => row.action_id),
    });
  },

  deleteCue(id: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromCuesById).get(id);
    if (!exists) throw new Error(`Cue not found: ${id}`);
    // Capture cascade victims before deleting so the patch reflects them.
    const affectedMacroIds = (this.db.prepare(
      SQL.selectActionStepsByCueId
    ).all(id) as Array<{ action_id: string }>).map((row) => row.action_id);
    const orphanedBindingIds = (this.db.prepare(
      SQL.selectIdFromTriggerBindingsByTargetTypeAndTargetId
    ).all(id) as Array<{ id: string }>).map((row) => row.id);

    const tx = this.db.transaction(() => {
      this.db.prepare(SQL.deleteActionStepsByCueId).run(id);
      this.db.prepare(SQL.deleteTriggerBindingsByTargetTypeAndTargetId).run(id);
      this.db.prepare(SQL.deleteCuesById).run(id);
    });
    tx();
    return this.buildPatch({
      deletedCueIds: [id],
      upsertMacroIds: affectedMacroIds,
      deletedTriggerBindingIds: orphanedBindingIds,
    });
  },

  listMacros(): Macro[] {
    const rows = this.db.prepare(
      SQL.selectActions
    ).all() as Array<{
      id: string;
      name: string;
      description: string;
      scope_level: string;
      on_scope_exit: string;
      loop_enabled: number;
      loop_count: number | null;
      order_index: number;
      created_at: string;
      updated_at: string;
    }>;

    const cuesByMacroId = this.getMacroCuesByMacroIds(rows.map((row) => row.id));

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      cues: cuesByMacroId.get(row.id) ?? [],
      scopeLevel: row.scope_level as ScopeLevel,
      onScopeExit: row.on_scope_exit as OnScopeExit,
      loopEnabled: row.loop_enabled === 1,
      loopCount: row.loop_count,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  createMacro(input: MacroCreateInput): SnapshotPatch {
    const now = nowIso();
    const macroId = createId();
    const name = input.name.trim() || 'Untitled macro';
    const description = input.description?.trim() ?? '';
    const cues = input.cues ?? [];
    const scopeLevel: ScopeLevel = input.scopeLevel ?? 'global';
    const onScopeExit: OnScopeExit = input.onScopeExit ?? 'cancel';
    const loopEnabled = input.loopEnabled ? 1 : 0;
    const loopCount = normalizeLoopCount(input.loopCount);

    const nextOrder = this.getNextOrderIndex('actions');
    const insertMacro = this.db.prepare(
      SQL.insertActions
    );
    const insertMacroCue = this.db.prepare(
      SQL.insertActionSteps
    );

    const tx = this.db.transaction(() => {
      insertMacro.run(macroId, name, description, scopeLevel, onScopeExit, loopEnabled, loopCount, nextOrder, now, now);
      for (const macroCue of cues) {
        const cue = this.getCue(macroCue.cueId);
        insertMacroCue.run(
          createId(),
          macroId,
          cue.id,
          cue.kind,
          macroCue.orderIndex,
          JSON.stringify(cue.payload),
          cue.failurePolicy,
          normalizeDelayMs(macroCue.delayBeforeMs),
          normalizeDelayMs(macroCue.delayAfterMs),
          now,
          now,
        );
      }
    });
    tx();

    return this.buildPatch({ upsertMacroIds: [macroId] });
  },

  updateMacro(input: MacroUpdateInput): SnapshotPatch {
    const existing = this.db.prepare(
      SQL.selectActionsById
    ).get(input.id) as {
      id: string;
      name: string;
      description: string;
      scope_level: string;
      on_scope_exit: string;
      loop_enabled: number;
      loop_count: number | null;
    } | undefined;
    if (!existing) throw new Error(`Macro not found: ${input.id}`);

    const updateMacro = this.db.prepare(
      SQL.updateActionsById
    );
    const deleteMacroCues = this.db.prepare(SQL.deleteActionStepsByActionId);
    const insertMacroCue = this.db.prepare(
      SQL.insertActionSteps
    );
    const now = nowIso();

    const tx = this.db.transaction(() => {
      updateMacro.run(
        input.name?.trim() || existing.name,
        input.description?.trim() ?? existing.description,
        input.scopeLevel ?? existing.scope_level,
        input.onScopeExit ?? existing.on_scope_exit,
        input.loopEnabled !== undefined ? (input.loopEnabled ? 1 : 0) : existing.loop_enabled,
        input.loopCount !== undefined ? normalizeLoopCount(input.loopCount) : existing.loop_count,
        now,
        input.id,
      );

      if (input.cues !== undefined) {
        deleteMacroCues.run(input.id);
        for (const macroCue of input.cues) {
          const cue = this.getCue(macroCue.cueId);
          insertMacroCue.run(
            macroCue.id ?? createId(),
            input.id,
            cue.id,
            cue.kind,
            macroCue.orderIndex,
            JSON.stringify(cue.payload),
            cue.failurePolicy,
            normalizeDelayMs(macroCue.delayBeforeMs),
            normalizeDelayMs(macroCue.delayAfterMs),
            now,
            now,
          );
        }
      }
    });
    tx();

    return this.buildPatch({ upsertMacroIds: [input.id] });
  },

  deleteMacro(id: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromActionsById).get(id);
    if (!exists) throw new Error(`Macro not found: ${id}`);
    const orphanedBindingIds = (this.db.prepare(
      SQL.selectIdFromTriggerBindingsByTargetTypeAndTargetId2
    ).all(id) as Array<{ id: string }>).map((row) => row.id);

    let upsertMacroIds: Id[] = [];
    const tx = this.db.transaction(() => {
      this.db.prepare(SQL.deleteActionsById).run(id);
      this.db.prepare(SQL.deleteActionStepsByActionId).run(id);
      this.db.prepare(SQL.deleteTriggerBindingsByTargetTypeAndTargetId2).run(id);
      upsertMacroIds = this.normalizeOrderIndexWithinTransaction('actions');
    });
    tx();
    return this.buildPatch({
      deletedMacroIds: [id],
      upsertMacroIds,
      deletedTriggerBindingIds: orphanedBindingIds,
    });
  },

  /** Absolute-position reorder of the macro list (v28 `order_index`). */
  setMacroOrder(macroId: Id, newOrder: number): SnapshotPatch {
    const upsertMacroIds = this.setFlatTableOrder('actions', macroId, newOrder, 'Macro');
    return this.buildPatch({ upsertMacroIds });
  },

  listTriggerBindings(): TriggerBinding[] {
    const rows = this.db.prepare(
      SQL.selectTriggerBindings
    ).all() as Array<{
      id: string;
      trigger_type: string;
      source_id: string | null;
      target_type: string | null;
      target_id: string | null;
      config_json: string;
      enabled: number;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      triggerType: row.trigger_type as TriggerType,
      sourceId: row.source_id,
      targetType: (row.target_type ?? 'macro') as TriggerBindingTargetType,
      targetId: row.target_id ?? '',
      config: parseJson<Record<string, unknown>>(row.config_json),
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  createTriggerBinding(input: TriggerBindingCreateInput): SnapshotPatch {
    const now = nowIso();
    const id = createId();
    this.db.prepare(
      SQL.insertTriggerBindings
    ).run(
      id,
      input.triggerType,
      input.sourceId,
      input.targetType,
      input.targetId,
      JSON.stringify(input.config ?? {}),
      input.enabled === false ? 0 : 1,
      now,
      now,
    );

    return this.buildPatch({ upsertTriggerBindingIds: [id] });
  },

  deleteTriggerBinding(id: Id): SnapshotPatch {
    this.db.prepare(SQL.deleteTriggerBindingsById).run(id);
    return this.buildPatch({ deletedTriggerBindingIds: [id] });
  },

  // ─── Playback schedules ─────────────────────────────────────────────
  // Independent automation records (migration v31): one row per schedule in
  // `playback_schedules`, addressed by its stable id (`timing:<type>:<itemId>`
  // for slide-timing, `audio:<assetId>` for audio-sync — the same ids the UI
  // saves against, so at most one enabled schedule can exist per owner).
  // Reads and undo/redo paths decode structurally only and keep permitting
  // stale references (a deleted slide/item/asset simply stops matching at
  // runtime selection); only new saves run the strict reference checks
  // below. There are no foreign keys by design: deleting referenced content
  // must never cascade here.

  listPlaybackSchedules(): PlaybackSchedule[] {
    const rows = this.db.prepare(
      SQL.selectPlaybackSchedules
    ).all() as PlaybackScheduleRow[];
    return rows.map((row) => this.readPlaybackScheduleRow(row, 'listPlaybackSchedules'));
  },

  savePlaybackSchedule(schedule: PlaybackSchedule): SnapshotPatch {
    const decoded = decodePlaybackSchedule(schedule, resolvedInputContext('savePlaybackSchedule', 'schedule'));
    this.assertPlaybackScheduleSaveable(decoded);

    const now = nowIso();
    const existing = this.db.prepare(
      SQL.selectCreatedAtFromPlaybackSchedulesById
    ).get(decoded.id) as { created_at: string } | undefined;
    const createdAt = existing?.created_at ?? now;
    const itemRefJson = decoded.itemRef ? JSON.stringify(decoded.itemRef) : null;
    const stepsJson = decoded.kind === 'slide-timing' ? JSON.stringify(decoded.steps) : null;
    const audioAssetId = decoded.kind === 'audio-sync' ? decoded.audioAssetId : null;
    const markersJson = decoded.kind === 'audio-sync' ? JSON.stringify(decoded.markers) : null;

    let disabledConflictIds: Id[] = [];
    const tx = this.db.transaction(() => {
      this.db.prepare(
        SQL.upsertPlaybackSchedules
      ).run(
        decoded.id, itemRefJson, decoded.enabled ? 1 : 0, decoded.kind,
        stepsJson, audioAssetId, markersJson, createdAt, now,
      );
      disabledConflictIds = this.disableConflictingPlaybackSchedules(decoded, now);
    });
    tx();

    return this.buildPatch({ upsertPlaybackScheduleIds: [decoded.id, ...disabledConflictIds] });
  },

  deletePlaybackSchedule(id: Id): SnapshotPatch {
    // Idempotent: a repeated delete (e.g. a queued UI removal racing a save)
    // evicts the record from the renderer cache without failing.
    this.db.prepare(SQL.deletePlaybackSchedulesById).run(id);
    return this.buildPatch({ deletedPlaybackScheduleIds: [id] });
  },
});

export const automationInternals = defineMethods<AutomationInternals>({
  readPlaybackScheduleRow(row: PlaybackScheduleRow, operation: string): PlaybackSchedule {
    const itemRef = row.item_ref_json ? parseJson<ItemRef | null>(row.item_ref_json) : null;
    const candidate = row.kind === 'slide-timing'
      ? {
        id: row.id,
        itemRef,
        enabled: row.enabled === 1,
        kind: row.kind,
        steps: row.steps_json ? parseJson(row.steps_json) : [],
      }
      : {
        id: row.id,
        itemRef,
        enabled: row.enabled === 1,
        kind: row.kind,
        audioAssetId: row.audio_asset_id ?? '',
        markers: row.markers_json ? parseJson(row.markers_json) : [],
      };
    return decodePlaybackSchedule(candidate, persistedContext(operation, `playback_schedules.${row.id}`));
  },

  getPlaybackSchedulesByIds(ids: Id[]): PlaybackSchedule[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db.prepare(
        `SELECT id, item_ref_json, enabled, kind, steps_json, audio_asset_id, markers_json, created_at, updated_at
         FROM playback_schedules
         WHERE id IN (${placeholders})
         ORDER BY created_at ASC, id ASC`
      ).all(...idChunk) as PlaybackScheduleRow[];
    }).sort((left, right) =>
      left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => this.readPlaybackScheduleRow(row, 'getPlaybackSchedulesByIds'));
  },

  /**
   * Strict new-save reference checks for one structurally-valid schedule.
   * Stale references are a read/undo concern, never a save concern: saving
   * against a missing item, a slide outside the bound item, or a
   * non-audio/missing asset fails here, before any write.
   */
  assertPlaybackScheduleSaveable(schedule: PlaybackSchedule): void {
    if (schedule.kind === 'slide-timing') {
      if (schedule.itemRef) {
        const expectedId = buildSlideTimingScheduleId(schedule.itemRef);
        if (schedule.id !== expectedId) {
          throw new Error(`Playback schedule id must be ${expectedId} for its bound item, got ${schedule.id}`);
        }
        this.assertPlaybackScheduleItemExists(schedule.itemRef);
        for (const step of schedule.steps) {
          this.assertPlaybackScheduleSlideOwned(step.slideId, schedule.itemRef);
        }
      } else if (!schedule.id.startsWith('timing:')) {
        throw new Error(`Unbound slide-timing schedule id must start with 'timing:', got ${schedule.id}`);
      }
      if (schedule.enabled) {
        if (!schedule.itemRef) throw new Error('An enabled slide-timing schedule must be bound to an item');
        if (schedule.steps.length === 0) throw new Error('An enabled slide-timing schedule must have at least one step');
      }
      return;
    }

    const expectedId = buildAudioSyncScheduleId(schedule.audioAssetId);
    if (schedule.id !== expectedId) {
      throw new Error(`Playback schedule id must be ${expectedId} for its audio asset, got ${schedule.id}`);
    }
    this.assertPlaybackScheduleAudioAsset(schedule.audioAssetId);
    if (schedule.itemRef) {
      this.assertPlaybackScheduleItemExists(schedule.itemRef);
      for (const marker of schedule.markers) {
        if (marker.slideId !== null) this.assertPlaybackScheduleSlideOwned(marker.slideId, schedule.itemRef);
      }
    }
    if (schedule.enabled) {
      // Only enabled audio schedules require an item binding and
      // destinations; disabled drafts may keep null bindings while the
      // operator is still recording markers.
      if (!schedule.itemRef) throw new Error('An enabled audio-sync schedule must be bound to an item');
      if (schedule.markers.length === 0) throw new Error('An enabled audio-sync schedule must have at least one marker');
      for (const marker of schedule.markers) {
        if (marker.slideId === null) throw new Error(`An enabled audio-sync schedule must assign every marker a slide (marker ${marker.id})`);
      }
    }
  },

  assertPlaybackScheduleItemExists(itemRef: ItemRef): void {
    const owner = this.resolveItemOwnerRow(itemRef.id);
    if (!owner) throw new Error(`Playback schedule references missing item: ${itemRef.id}`);
    if (owner.type !== itemRef.type) {
      throw new Error(`Playback schedule item ${itemRef.id} is a ${owner.type}, not a ${itemRef.type}`);
    }
  },

  assertPlaybackScheduleSlideOwned(slideId: Id, itemRef: ItemRef): void {
    const row = this.db.prepare(
      SQL.selectPresentationIdAndLyricIdFromSlidesById
    ).get(slideId) as { presentation_id: string | null; lyric_id: string | null } | undefined;
    if (!row) throw new Error(`Playback schedule references missing slide: ${slideId}`);
    const ownerId = itemRef.type === 'presentation' ? row.presentation_id : row.lyric_id;
    if (ownerId !== itemRef.id) {
      throw new Error(`Playback schedule slide ${slideId} does not belong to ${itemRef.type} ${itemRef.id}`);
    }
  },

  assertPlaybackScheduleAudioAsset(audioAssetId: Id): void {
    const audio = this.db.prepare(SQL.selectIdFromAudioAssetsById).get(audioAssetId);
    if (audio) return;
    for (const table of ['image_assets', 'video_assets'] as const) {
      if (this.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(audioAssetId)) {
        throw new Error(`Playback schedule asset ${audioAssetId} is not an audio asset`);
      }
    }
    throw new Error(`Playback schedule references missing audio asset: ${audioAssetId}`);
  },

  /**
   * Disables other enabled schedules that would conflict with `saved` over
   * the same owner (same bound item for slide-timing, same audio asset for
   * audio-sync) so at most one enabled schedule drives an owner. Only runs
   * for enabled saves; returns the ids it disabled for the patch.
   */
  disableConflictingPlaybackSchedules(saved: PlaybackSchedule, now: string): Id[] {
    if (!saved.enabled) return [];
    if (saved.kind === 'slide-timing') {
      if (!saved.itemRef) return [];
      const candidates = this.db.prepare(
        SQL.selectIdAndItemRefJsonFromPlaybackSchedulesByKindAndEnabledAndId
      ).all(saved.id) as Array<{ id: string; item_ref_json: string | null }>;
      const conflicts = candidates.filter((candidate) => {
        if (!candidate.item_ref_json) return false;
        try {
          const ref = parseJson<ItemRef | null>(candidate.item_ref_json);
          return ref !== null && ref.type === saved.itemRef!.type && ref.id === saved.itemRef!.id;
        } catch {
          return false;
        }
      }).map((candidate) => candidate.id);
      if (conflicts.length === 0) return [];
      const update = this.db.prepare(SQL.updatePlaybackSchedulesById);
      for (const id of conflicts) update.run(now, id);
      return conflicts;
    }
    const conflicts = (this.db.prepare(
      SQL.selectIdFromPlaybackSchedulesByKindAndEnabledAndAudioAssetId
    ).all(saved.audioAssetId, saved.id) as Array<{ id: string }>).map((row) => row.id);
    if (conflicts.length === 0) return [];
    const update = this.db.prepare(SQL.updatePlaybackSchedulesById);
    for (const id of conflicts) update.run(now, id);
    return conflicts;
  },

  getCue(cueId: Id): Cue {
    const row = this.db.prepare(
      SQL.selectCuesById2
    ).get(cueId) as {
      id: string;
      kind: string;
      payload_json: string;
      failure_policy: string;
      created_at: string;
      updated_at: string;
    } | undefined;

    if (!row) throw new Error(`Cue not found: ${cueId}`);

    return {
      id: row.id,
      kind: row.kind as CueKind,
      payload: decodeCuePayloadJson(row.payload_json, persistedContext('getCueById', `cues.${row.id}.payload_json`)),
      failurePolicy: row.failure_policy as CueFailurePolicy,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  },

  getMacroCuesByMacroIds(macroIds: Id[]): Map<Id, MacroCue[]> {
    const byMacroId = new Map<Id, MacroCue[]>();
    for (const macroId of macroIds) byMacroId.set(macroId, []);
    if (macroIds.length === 0) return byMacroId;

    const rows = chunkValues(macroIds).flatMap((macroIdChunk) => {
      const placeholders = macroIdChunk.map(() => '?').join(', ');
      return this.db.prepare(
        `SELECT step.id, step.action_id, step.cue_id, step.order_index,
                step.delay_before_ms AS step_delay_before_ms, step.delay_after_ms AS step_delay_after_ms,
                step.created_at, step.updated_at,
                cue.kind AS cue_kind, cue.payload_json AS cue_payload_json,
                cue.failure_policy AS cue_failure_policy,
                cue.created_at AS cue_created_at, cue.updated_at AS cue_updated_at
         FROM action_steps step
         JOIN cues cue ON cue.id = step.cue_id
         WHERE step.action_id IN (${placeholders})
         ORDER BY step.order_index ASC, step.created_at ASC, step.id ASC`
      ).all(...macroIdChunk) as Array<{
        id: string;
        action_id: string;
        cue_id: string;
        order_index: number;
        step_delay_before_ms: number;
        step_delay_after_ms: number;
        created_at: string;
        updated_at: string;
        cue_kind: string;
        cue_payload_json: string;
        cue_failure_policy: string;
        cue_created_at: string;
        cue_updated_at: string;
      }>;
    });

    for (const row of rows) {
      const cues = byMacroId.get(row.action_id) ?? [];
      cues.push({
        id: row.id,
        macroId: row.action_id,
        cueId: row.cue_id,
        cue: {
          id: row.cue_id,
          kind: row.cue_kind as CueKind,
          payload: decodeCuePayloadJson(row.cue_payload_json, persistedContext('getMacroCuesByMacroIds', `cues.${row.cue_id}.payload_json`)),
          failurePolicy: row.cue_failure_policy as CueFailurePolicy,
          createdAt: row.cue_created_at,
          updatedAt: row.cue_updated_at,
        },
        orderIndex: row.order_index,
        delayBeforeMs: row.step_delay_before_ms,
        delayAfterMs: row.step_delay_after_ms,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
      byMacroId.set(row.action_id, cues);
    }

    return byMacroId;
  },

  getCuesByIds(ids: Id[]): Cue[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(', ');
      return this.db.prepare(
        `SELECT id, kind, payload_json, failure_policy, created_at, updated_at
         FROM cues
         WHERE id IN (${placeholders})
         ORDER BY updated_at DESC, created_at DESC, id ASC`
      ).all(...idChunk) as Array<{
        id: string;
        kind: string;
        payload_json: string;
        failure_policy: string;
        created_at: string;
        updated_at: string;
      }>;
    }).sort((left, right) =>
      right.updated_at.localeCompare(left.updated_at)
      || right.created_at.localeCompare(left.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as CueKind,
      payload: decodeCuePayloadJson(row.payload_json, persistedContext('getCuesByIds', `cues.${row.id}.payload_json`)),
      failurePolicy: row.failure_policy as CueFailurePolicy,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getMacrosByIds(ids: Id[]): Macro[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(', ');
      return this.db.prepare(
        `SELECT id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, order_index, created_at, updated_at
         FROM actions
         WHERE id IN (${placeholders})
         ORDER BY order_index ASC, created_at ASC, id ASC`
      ).all(...idChunk) as Array<{
        id: string;
        name: string;
        description: string;
        scope_level: string;
        on_scope_exit: string;
        loop_enabled: number;
        loop_count: number | null;
        order_index: number;
        created_at: string;
        updated_at: string;
      }>;
    }).sort((left, right) =>
      left.order_index - right.order_index
      || left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    const cuesByMacroId = this.getMacroCuesByMacroIds(rows.map((row) => row.id));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      cues: cuesByMacroId.get(row.id) ?? [],
      scopeLevel: row.scope_level as ScopeLevel,
      onScopeExit: row.on_scope_exit as OnScopeExit,
      loopEnabled: row.loop_enabled === 1,
      loopCount: row.loop_count,
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  getTriggerBindingsByIds(ids: Id[]): TriggerBinding[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(', ');
      return this.db.prepare(
        `SELECT id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at
         FROM trigger_bindings
         WHERE id IN (${placeholders})
         ORDER BY created_at ASC, id ASC`
      ).all(...idChunk) as Array<{
        id: string;
        trigger_type: string;
        source_id: string | null;
        target_type: string | null;
        target_id: string | null;
        config_json: string;
        enabled: number;
        created_at: string;
        updated_at: string;
      }>;
    }).sort((left, right) =>
      left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => ({
      id: row.id,
      triggerType: row.trigger_type as TriggerType,
      sourceId: row.source_id,
      targetType: (row.target_type ?? 'macro') as TriggerBindingTargetType,
      targetId: row.target_id ?? '',
      config: parseJson<Record<string, unknown>>(row.config_json),
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  },

  upsertCueRows(rows: readonly Cue[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertCues
    );
    for (const row of rows) {
      upsert.run(row.id, row.kind, JSON.stringify(row.payload), row.failurePolicy, row.createdAt, row.updatedAt);
    }
  },

  upsertMacroRows(rows: readonly Macro[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const macroIds = rows.map((row) => row.id);
    this.deleteRowsByColumn('action_steps', 'action_id', macroIds);
    const upsertMacro = this.db.prepare(
      SQL.upsertActions
    );
    const insertStep = this.db.prepare(
      SQL.insertActionSteps
    );
    for (const row of rows) {
      upsertMacro.run(
        row.id,
        row.name,
        row.description,
        row.scopeLevel,
        row.onScopeExit,
        row.loopEnabled ? 1 : 0,
        row.loopCount,
        row.order ?? 0,
        row.createdAt,
        row.updatedAt,
      );
      for (const step of row.cues) {
        insertStep.run(
          step.id,
          row.id,
          step.cueId,
          step.cue.kind,
          step.orderIndex,
          JSON.stringify(step.cue.payload),
          step.cue.failurePolicy,
          normalizeDelayMs(step.delayBeforeMs),
          normalizeDelayMs(step.delayAfterMs),
          step.createdAt,
          step.updatedAt,
        );
      }
    }
  },

  upsertTriggerBindingRows(rows: readonly TriggerBinding[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertTriggerBindings
    );
    for (const row of rows) {
      upsert.run(
        row.id,
        row.triggerType,
        row.sourceId,
        row.targetType,
        row.targetId,
        JSON.stringify(row.config),
        row.enabled ? 1 : 0,
        row.createdAt,
        row.updatedAt,
      );
    }
  },

  upsertPlaybackScheduleRows(rows: readonly PlaybackSchedule[] | undefined): void {
    if (!rows || rows.length === 0) return;
    // Undo/redo path: inserts verbatim with no reference checks, so a patch
    // that restores a schedule whose slides were since deleted still applies
    // (it simply stops matching at runtime selection). Timestamps reuse the
    // existing row's created_at when present.
    const now = nowIso();
    const findCreatedAt = this.db.prepare(SQL.selectCreatedAtFromPlaybackSchedulesById);
    const upsert = this.db.prepare(
      SQL.upsertPlaybackSchedules
    );
    for (const row of rows) {
      const created = findCreatedAt.get(row.id) as { created_at: string } | undefined;
      upsert.run(
        row.id,
        row.itemRef ? JSON.stringify(row.itemRef) : null,
        row.enabled ? 1 : 0,
        row.kind,
        row.kind === 'slide-timing' ? JSON.stringify(row.steps) : null,
        row.kind === 'audio-sync' ? row.audioAssetId : null,
        row.kind === 'audio-sync' ? JSON.stringify(row.markers) : null,
        created?.created_at ?? now,
        now,
      );
    }
  },
});
