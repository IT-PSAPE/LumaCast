import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { decodeAutomationStepsJson, decodeCuePayloadJson, decodePlaybackSchedule, buildAudioSyncScheduleId, buildSlideTimingScheduleId, findDuplicateStepId } from '@lumacast/protocol';
import type { CueCreateInput, CueUpdateInput, AutomationCreateInput, AutomationStepInput, AutomationUpdateInput, TriggerBindingCreateInput, SnapshotPatch } from '@lumacast/protocol';
import type { ItemRef } from '@lumacast/composition';
import { cueIdsInSteps, normalizeWaitMs, removeCueFromSteps } from '@lumacast/automation';
import type { AutomationStep, Cue, CueFailurePolicy, CueKind, Automation, OnScopeExit, PlaybackSchedule, ScopeLevel, TriggerBinding, TriggerBindingTargetType, TriggerType } from '@lumacast/automation';
import { defineMethods } from './define';
import { chunkValues, parseJson, persistedContext, resolvedInputContext } from './support';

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
  selectAutomationsUsingCue: `SELECT id, steps_json FROM automations WHERE instr(steps_json, ?) > 0`,
  updateAutomationStepsById: `UPDATE automations SET steps_json = ? WHERE id = ?`,
  selectIdFromCuesById: `SELECT id FROM cues WHERE id = ?`,
  selectIdFromTriggerBindingsByTargetTypeAndTargetId: `SELECT id FROM trigger_bindings WHERE target_type = 'cue' AND target_id = ?`,
  deleteTriggerBindingsByTargetTypeAndTargetId: `DELETE FROM trigger_bindings WHERE target_type = 'cue' AND target_id = ?`,
  deleteCuesById: `DELETE FROM cues WHERE id = ?`,
  selectAutomations: `SELECT id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json, order_index, created_at, updated_at
    FROM automations ORDER BY order_index ASC, created_at ASC, id ASC`,
  insertAutomations: `INSERT INTO automations
    (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectAutomationsById: `SELECT id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json FROM automations WHERE id = ?`,
  updateAutomationsById: `UPDATE automations
    SET name = ?, description = ?, scope_level = ?, on_scope_exit = ?, loop_enabled = ?, loop_count = ?, steps_json = ?, updated_at = ?
    WHERE id = ?`,
  selectIdFromAutomationsById: `SELECT id FROM automations WHERE id = ?`,
  selectIdFromTriggerBindingsByTargetTypeAndTargetId2: `SELECT id FROM trigger_bindings WHERE target_type = 'automation' AND target_id = ?`,
  deleteAutomationsById: `DELETE FROM automations WHERE id = ?`,
  deleteTriggerBindingsByTargetTypeAndTargetId2: `DELETE FROM trigger_bindings WHERE target_type = 'automation' AND target_id = ?`,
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
  upsertAutomations: `INSERT INTO automations (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      scope_level = excluded.scope_level,
      on_scope_exit = excluded.on_scope_exit,
      loop_enabled = excluded.loop_enabled,
      loop_count = excluded.loop_count,
      steps_json = excluded.steps_json,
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

interface AutomationRow {
  id: string;
  name: string;
  description: string;
  scope_level: string;
  on_scope_exit: string;
  loop_enabled: number;
  loop_count: number | null;
  steps_json: string;
  order_index: number;
  created_at: string;
  updated_at: string;
}

function readAutomationRow(row: AutomationRow, operation: string): Automation {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    steps: decodeAutomationStepsJson(row.steps_json, persistedContext(operation, `automations.${row.id}.steps_json`)),
    scopeLevel: row.scope_level as ScopeLevel,
    onScopeExit: row.on_scope_exit as OnScopeExit,
    loopEnabled: row.loop_enabled === 1,
    loopCount: row.loop_count,
    order: row.order_index,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The one place that turns the steps a caller sent into stored steps: ids left
 * out are filled in, waits are clamped to what a timer can hold. Ids that are
 * given must be unique within the automation (steps, branches and paths alike).
 */
function withStepIds(steps: readonly AutomationStepInput[]): AutomationStep[] {
  return steps.map((step): AutomationStep => {
    const id = step.id ?? createId();
    switch (step.kind) {
      case 'cue': return { id, kind: 'cue', cueId: step.cueId };
      case 'wait': return { id, kind: 'wait', durationMs: normalizeWaitMs(step.durationMs) };
      case 'parallel': return { id, kind: 'parallel', branches: step.branches.map((branch) => ({ id: branch.id ?? createId(), steps: withStepIds(branch.steps) })) };
      case 'decision': return {
        id,
        kind: 'decision',
        paths: step.paths.map((path) => ({ id: path.id ?? createId(), when: path.when, steps: withStepIds(path.steps) })),
        otherwise: withStepIds(step.otherwise),
      };
    }
  });
}

export interface AutomationApi {
  listCues(): Cue[];
  createCue(input: CueCreateInput): SnapshotPatch;
  updateCue(input: CueUpdateInput): SnapshotPatch;
  deleteCue(id: Id): SnapshotPatch;
  listAutomations(): Automation[];
  createAutomation(input: AutomationCreateInput): SnapshotPatch;
  updateAutomation(input: AutomationUpdateInput): SnapshotPatch;
  deleteAutomation(id: Id): SnapshotPatch;
  /** Absolute-position reorder of the automation list (v28 `order_index`). */
  setAutomationOrder(automationId: Id, newOrder: number): SnapshotPatch;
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
  /** Validates the steps of a write (unique ids, every cue exists) and returns them with ids filled in. */
  resolveAutomationSteps(steps: readonly AutomationStepInput[]): AutomationStep[];
  /** Every automation, with its steps, that uses the cue anywhere in its tree. */
  findAutomationsUsingCue(cueId: Id): Array<{ id: Id; steps: AutomationStep[] }>;
  getCuesByIds(ids: Id[]): Cue[];
  getAutomationsByIds(ids: Id[]): Automation[];
  getTriggerBindingsByIds(ids: Id[]): TriggerBinding[];
  upsertCueRows(rows: readonly Cue[] | undefined): void;
  upsertAutomationRows(rows: readonly Automation[] | undefined): void;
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
    // Automations that use the cue anywhere in their steps carry it into the patch.
    return this.buildPatch({
      upsertCueIds: [input.id],
      upsertAutomationIds: this.findAutomationsUsingCue(input.id).map((automation) => automation.id),
    });
  },

  deleteCue(id: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromCuesById).get(id);
    if (!exists) throw new Error(`Cue not found: ${id}`);
    // Capture cascade victims before deleting so the patch reflects them.
    const affectedAutomations = this.findAutomationsUsingCue(id);
    const orphanedBindingIds = (this.db.prepare(
      SQL.selectIdFromTriggerBindingsByTargetTypeAndTargetId
    ).all(id) as Array<{ id: string }>).map((row) => row.id);

    // Steps keep no foreign key to their cue (ADR-0149), so the cue's steps
    // leave every automation here, in the same transaction as the cue.
    const tx = this.db.transaction(() => {
      const updateSteps = this.db.prepare(SQL.updateAutomationStepsById);
      for (const automation of affectedAutomations) {
        updateSteps.run(JSON.stringify(removeCueFromSteps(automation.steps, id)), automation.id);
      }
      this.db.prepare(SQL.deleteTriggerBindingsByTargetTypeAndTargetId).run(id);
      this.db.prepare(SQL.deleteCuesById).run(id);
    });
    tx();
    return this.buildPatch({
      deletedCueIds: [id],
      upsertAutomationIds: affectedAutomations.map((automation) => automation.id),
      deletedTriggerBindingIds: orphanedBindingIds,
    });
  },

  listAutomations(): Automation[] {
    const rows = this.db.prepare(SQL.selectAutomations).all() as unknown as AutomationRow[];
    return rows.map((row) => readAutomationRow(row, 'listAutomations'));
  },

  createAutomation(input: AutomationCreateInput): SnapshotPatch {
    const now = nowIso();
    const automationId = createId();
    const name = input.name.trim() || 'Untitled automation';
    const description = input.description?.trim() ?? '';
    const steps = this.resolveAutomationSteps(input.steps ?? []);
    const scopeLevel: ScopeLevel = input.scopeLevel ?? 'global';
    const onScopeExit: OnScopeExit = input.onScopeExit ?? 'cancel';
    const loopEnabled = input.loopEnabled ? 1 : 0;
    const loopCount = normalizeLoopCount(input.loopCount);

    const nextOrder = this.getNextOrderIndex('automations');
    const insertAutomation = this.db.prepare(SQL.insertAutomations);

    const tx = this.db.transaction(() => {
      insertAutomation.run(automationId, name, description, scopeLevel, onScopeExit, loopEnabled, loopCount, JSON.stringify(steps), nextOrder, now, now);
    });
    tx();

    return this.buildPatch({ upsertAutomationIds: [automationId] });
  },

  updateAutomation(input: AutomationUpdateInput): SnapshotPatch {
    const existing = this.db.prepare(
      SQL.selectAutomationsById
    ).get(input.id) as {
      name: string;
      description: string;
      scope_level: string;
      on_scope_exit: string;
      loop_enabled: number;
      loop_count: number | null;
      steps_json: string;
    } | undefined;
    if (!existing) throw new Error(`Automation not found: ${input.id}`);

    const stepsJson = input.steps !== undefined
      ? JSON.stringify(this.resolveAutomationSteps(input.steps))
      : existing.steps_json;
    const updateAutomation = this.db.prepare(SQL.updateAutomationsById);
    const now = nowIso();

    const tx = this.db.transaction(() => {
      updateAutomation.run(
        input.name?.trim() || existing.name,
        input.description?.trim() ?? existing.description,
        input.scopeLevel ?? existing.scope_level,
        input.onScopeExit ?? existing.on_scope_exit,
        input.loopEnabled === undefined ? existing.loop_enabled : (input.loopEnabled ? 1 : 0),
        input.loopCount === undefined ? existing.loop_count : normalizeLoopCount(input.loopCount),
        stepsJson,
        now,
        input.id,
      );
    });
    tx();

    return this.buildPatch({ upsertAutomationIds: [input.id] });
  },

  deleteAutomation(id: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromAutomationsById).get(id);
    if (!exists) throw new Error(`Automation not found: ${id}`);
    const orphanedBindingIds = (this.db.prepare(
      SQL.selectIdFromTriggerBindingsByTargetTypeAndTargetId2
    ).all(id) as Array<{ id: string }>).map((row) => row.id);

    let upsertAutomationIds: Id[] = [];
    const tx = this.db.transaction(() => {
      this.db.prepare(SQL.deleteAutomationsById).run(id);
      this.db.prepare(SQL.deleteTriggerBindingsByTargetTypeAndTargetId2).run(id);
      upsertAutomationIds = this.normalizeOrderIndexWithinTransaction('automations');
    });
    tx();
    return this.buildPatch({
      deletedAutomationIds: [id],
      upsertAutomationIds,
      deletedTriggerBindingIds: orphanedBindingIds,
    });
  },

  /** Absolute-position reorder of the automation list (v28 `order_index`). */
  setAutomationOrder(automationId: Id, newOrder: number): SnapshotPatch {
    const upsertAutomationIds = this.setFlatTableOrder('automations', automationId, newOrder, 'Automation');
    return this.buildPatch({ upsertAutomationIds });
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
      targetType: (row.target_type ?? 'automation') as TriggerBindingTargetType,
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

  resolveAutomationSteps(input: readonly AutomationStepInput[]): AutomationStep[] {
    const duplicate = findDuplicateStepId(input);
    if (duplicate !== undefined) throw new Error(`Duplicate step id: ${duplicate}`);
    const steps = withStepIds(input);
    for (const cueId of cueIdsInSteps(steps)) this.getCue(cueId);
    return steps;
  },

  findAutomationsUsingCue(cueId: Id): Array<{ id: Id; steps: AutomationStep[] }> {
    // `instr` narrows the scan to rows that mention the id; the decoded tree decides.
    const rows = this.db.prepare(SQL.selectAutomationsUsingCue).all(JSON.stringify(cueId)) as Array<{ id: string; steps_json: string }>;
    return rows
      .map((row) => ({
        id: row.id,
        steps: decodeAutomationStepsJson(row.steps_json, persistedContext('findAutomationsUsingCue', `automations.${row.id}.steps_json`)),
      }))
      .filter((automation) => cueIdsInSteps(automation.steps).includes(cueId));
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

  getAutomationsByIds(ids: Id[]): Automation[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(', ');
      return this.db.prepare(
        `SELECT id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json, order_index, created_at, updated_at
         FROM automations
         WHERE id IN (${placeholders})
         ORDER BY order_index ASC, created_at ASC, id ASC`
      ).all(...idChunk) as unknown as AutomationRow[];
    }).sort((left, right) =>
      left.order_index - right.order_index
      || left.created_at.localeCompare(right.created_at)
      || left.id.localeCompare(right.id)
    );
    return rows.map((row) => readAutomationRow(row, 'getAutomationsByIds'));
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
      targetType: (row.target_type ?? 'automation') as TriggerBindingTargetType,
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

  upsertAutomationRows(rows: readonly Automation[] | undefined): void {
    if (!rows || rows.length === 0) return;
    // Undo/redo path: the row is written verbatim, steps included, with no
    // reference checks. A restored automation may name a cue that a later patch
    // restores or deletes; the order patches apply in is the caller's business.
    const upsertAutomation = this.db.prepare(SQL.upsertAutomations);
    for (const row of rows) {
      upsertAutomation.run(
        row.id,
        row.name,
        row.description,
        row.scopeLevel,
        row.onScopeExit,
        row.loopEnabled ? 1 : 0,
        row.loopCount,
        JSON.stringify(row.steps),
        row.order ?? 0,
        row.createdAt,
        row.updatedAt,
      );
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
