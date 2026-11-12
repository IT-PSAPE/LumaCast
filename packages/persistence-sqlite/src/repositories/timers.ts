import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { Timer, TimerFormat, TimerKind, TimerThreshold } from '@lumacast/composition';
import type { TimerCreateInput, TimerUpdateInput, SnapshotPatch } from '@lumacast/protocol';
import { defineMethods } from './define';
import { chunkValues, parseJson } from './support';

/** Named SQL statements for this module. */
const SQL = {
  selectTimers: `SELECT id, name, kind, duration_seconds, target_time, elapsed_start_seconds, elapsed_end_seconds, allow_overrun, format, thresholds_json, order_index, created_at, updated_at
    FROM timers ORDER BY order_index ASC, created_at ASC, id ASC`,
  countTimers: `SELECT COUNT(*) AS count FROM timers`,
  maxOrderIndexOfTimers: `SELECT MAX(order_index) AS maxOrder FROM timers`,
  insertTimers: `INSERT INTO timers (id, name, kind, duration_seconds, target_time, elapsed_start_seconds, elapsed_end_seconds, allow_overrun, format, thresholds_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectTimersById: `SELECT id, name, kind, duration_seconds, target_time, elapsed_start_seconds, elapsed_end_seconds, allow_overrun, format, thresholds_json, order_index
    FROM timers WHERE id = ?`,
  updateTimersById: `UPDATE timers
    SET name = ?, kind = ?, duration_seconds = ?, target_time = ?, elapsed_start_seconds = ?,
        elapsed_end_seconds = ?, allow_overrun = ?, format = ?, thresholds_json = ?, updated_at = ?
    WHERE id = ?`,
  selectIdAndOrderIndexFromTimers: `SELECT id, order_index FROM timers ORDER BY order_index ASC, created_at ASC, id ASC`,
  updateTimersById2: `UPDATE timers SET order_index = ?, updated_at = ? WHERE id = ?`,
  selectIdFromTimersById: `SELECT id FROM timers WHERE id = ?`,
  deleteTimersById: `DELETE FROM timers WHERE id = ?`,
  upsertTimers: `INSERT INTO timers (id, name, kind, duration_seconds, target_time, elapsed_start_seconds, elapsed_end_seconds, allow_overrun, format, thresholds_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      kind = excluded.kind,
      duration_seconds = excluded.duration_seconds,
      target_time = excluded.target_time,
      elapsed_start_seconds = excluded.elapsed_start_seconds,
      elapsed_end_seconds = excluded.elapsed_end_seconds,
      allow_overrun = excluded.allow_overrun,
      format = excluded.format,
      thresholds_json = excluded.thresholds_json,
      order_index = excluded.order_index,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
} as const;

const TIMER_KINDS = ['countdown', 'countdown-to-time', 'elapsed'] as const satisfies readonly TimerKind[];

const TIMER_FORMATS = ['mm:ss', 'hh:mm:ss'] as const satisfies readonly TimerFormat[];

function isValidTimerKind(value: string): value is TimerKind {
  return (TIMER_KINDS as readonly string[]).includes(value);
}

function isValidTimerFormat(value: string): value is TimerFormat {
  return (TIMER_FORMATS as readonly string[]).includes(value);
}

interface TimerRow {
  id: string;
  name: string;
  kind: string;
  duration_seconds: number;
  target_time: string | null;
  elapsed_start_seconds: number;
  elapsed_end_seconds: number | null;
  allow_overrun: number;
  format: string;
  thresholds_json: string;
  order_index: number;
  created_at: string;
  updated_at: string;
}

export interface TimersApi {
  listTimers(): Timer[];
  createTimer(input: TimerCreateInput): SnapshotPatch;
  updateTimer(input: TimerUpdateInput): SnapshotPatch;
  deleteTimer(id: Id): SnapshotPatch;
}

export interface TimersInternals {
  normalizeTimerOrder(): Id[];
  getTimersByIds(ids: readonly Id[]): Timer[];
  mapTimerRow(row: TimerRow, operation: string): Timer;
  upsertTimerRows(rows: readonly Timer[] | undefined): void;
}

export const timersApi = defineMethods<TimersApi>({
  // ─── Timers (ADR-0042) ──────────────────────────────────────────────────

  listTimers(): Timer[] {
    const rows = this.db
      .prepare(
        SQL.selectTimers
      )
      .all() as TimerRow[];
    return rows.map((row) => this.mapTimerRow(row, 'listTimers'));
  },

  createTimer(input: TimerCreateInput): SnapshotPatch {
    if (input.kind !== undefined && !isValidTimerKind(input.kind)) throw new Error(`Invalid timer kind: ${input.kind}`);
    if (input.format !== undefined && !isValidTimerFormat(input.format)) throw new Error(`Invalid timer format: ${input.format}`);

    const now = nowIso();
    const timerId = createId();
    const count = (this.db.prepare(SQL.countTimers).get() as { count: number }).count;
    const currentOrder = (this.db.prepare(SQL.maxOrderIndexOfTimers).get() as { maxOrder: number | null }).maxOrder ?? -1;
    const name = input.name?.trim() || `Timer ${count + 1}`;

    this.db
      .prepare(
        SQL.insertTimers
      )
      .run(
        timerId,
        name,
        input.kind ?? 'countdown',
        input.durationSeconds ?? 300,
        input.targetTime ?? null,
        input.elapsedStartSeconds ?? 0,
        input.elapsedEndSeconds ?? null,
        input.allowOverrun ? 1 : 0,
        input.format ?? 'mm:ss',
        JSON.stringify(input.thresholds ?? []),
        currentOrder + 1,
        now,
        now,
      );
    return this.buildPatch({ upsertTimerIds: [timerId] });
  },

  updateTimer(input: TimerUpdateInput): SnapshotPatch {
    const existing = this.db
      .prepare(
        SQL.selectTimersById
      )
      .get(input.id) as Omit<TimerRow, 'created_at' | 'updated_at'> | undefined;
    if (!existing) throw new Error(`Timer not found: ${input.id}`);

    const hasFieldUpdate = input.name !== undefined || input.kind !== undefined || input.durationSeconds !== undefined
      || 'targetTime' in input || input.elapsedStartSeconds !== undefined || 'elapsedEndSeconds' in input
      || input.allowOverrun !== undefined || input.format !== undefined || input.thresholds !== undefined;
    if (!hasFieldUpdate && input.order === undefined) return this.buildPatch({});

    if (input.name !== undefined && !input.name.trim()) throw new Error('Timer name must not be empty.');
    if (input.kind !== undefined && !isValidTimerKind(input.kind)) throw new Error(`Invalid timer kind: ${input.kind}`);
    if (input.format !== undefined && !isValidTimerFormat(input.format)) throw new Error(`Invalid timer format: ${input.format}`);
    if (input.order !== undefined && !Number.isFinite(input.order)) throw new Error('Timer order must be finite.');

    const now = nowIso();
    const affectedIds = new Set<Id>([input.id]);
    const tx = this.db.transaction(() => {
      if (hasFieldUpdate) {
        const name = input.name !== undefined ? input.name.trim() : existing.name;
        const kind = input.kind ?? existing.kind;
        const durationSeconds = input.durationSeconds ?? existing.duration_seconds;
        const targetTime = 'targetTime' in input ? input.targetTime ?? null : existing.target_time;
        const elapsedStartSeconds = input.elapsedStartSeconds ?? existing.elapsed_start_seconds;
        const elapsedEndSeconds = 'elapsedEndSeconds' in input ? input.elapsedEndSeconds ?? null : existing.elapsed_end_seconds;
        const allowOverrun = input.allowOverrun ?? (existing.allow_overrun === 1);
        const format = input.format ?? existing.format;
        const thresholdsJson = input.thresholds !== undefined ? JSON.stringify(input.thresholds) : existing.thresholds_json;

        this.db.prepare(
          SQL.updateTimersById
        ).run(name, kind, durationSeconds, targetTime, elapsedStartSeconds, elapsedEndSeconds, allowOverrun ? 1 : 0, format, thresholdsJson, now, input.id);
      }

      if (input.order !== undefined) {
        const timers = this.db
          .prepare(SQL.selectIdAndOrderIndexFromTimers)
          .all() as Array<{ id: string; order_index: number }>;
        const moved = timers.find((timer) => timer.id === input.id);
        if (!moved) throw new Error(`Timer not found: ${input.id}`);
        const reordered = timers.filter((timer) => timer.id !== input.id);
        const target = Math.max(0, Math.min(Math.trunc(input.order), reordered.length));
        reordered.splice(target, 0, moved);
        const updateOrder = this.db.prepare(SQL.updateTimersById2);
        reordered.forEach((timer, index) => {
          if (timer.order_index === index) return;
          updateOrder.run(index, now, timer.id);
          affectedIds.add(timer.id);
        });
      }
    });
    tx();
    return this.buildPatch({ upsertTimerIds: [...affectedIds] });
  },

  deleteTimer(id: Id): SnapshotPatch {
    const exists = this.db.prepare(SQL.selectIdFromTimersById).get(id);
    if (!exists) throw new Error(`Timer not found: ${id}`);

    let reorderedTimerIds: Id[] = [];
    const tx = this.db.transaction(() => {
      this.db.prepare(SQL.deleteTimersById).run(id);
      reorderedTimerIds = this.normalizeTimerOrder();
    });
    tx();

    // Linked text bindings deliberately keep their `timerId` — the canvas
    // renders a "--:--" placeholder for a dangling link, and deleting a
    // timer never rewrites element payloads.
    return this.buildPatch({
      deletedTimerIds: [id],
      upsertTimerIds: reorderedTimerIds,
    });
  },
});

export const timersInternals = defineMethods<TimersInternals>({
  normalizeTimerOrder(): Id[] {
    const timers = this.db
      .prepare(SQL.selectIdAndOrderIndexFromTimers)
      .all() as Array<{ id: string; order_index: number }>;
    const now = nowIso();
    const changed: Id[] = [];
    timers.forEach((timer, index) => {
      if (timer.order_index === index) return;
      this.db.prepare(SQL.updateTimersById2).run(index, now, timer.id);
      changed.push(timer.id);
    });
    return changed;
  },

  getTimersByIds(ids: readonly Id[]): Timer[] {
    if (ids.length === 0) return [];
    const rows = chunkValues(ids).flatMap((idChunk) => {
      const placeholders = idChunk.map(() => '?').join(',');
      return this.db.prepare(
        `SELECT id, name, kind, duration_seconds, target_time, elapsed_start_seconds, elapsed_end_seconds, allow_overrun, format, thresholds_json, order_index, created_at, updated_at
         FROM timers WHERE id IN (${placeholders})`
      ).all(...idChunk) as TimerRow[];
    });
    return rows
      .sort((left, right) => left.order_index - right.order_index || left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id))
      .map((row) => this.mapTimerRow(row, 'getTimersByIds'));
  },

  mapTimerRow(row: TimerRow, operation: string): Timer {
    if (!isValidTimerKind(row.kind)) {
      throw new Error(`[persisted/${operation}] timers.${row.id}.kind: invalid timer kind ${JSON.stringify(row.kind)}`);
    }
    if (!isValidTimerFormat(row.format)) {
      throw new Error(`[persisted/${operation}] timers.${row.id}.format: invalid timer format ${JSON.stringify(row.format)}`);
    }
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      durationSeconds: row.duration_seconds,
      targetTime: row.target_time,
      elapsedStartSeconds: row.elapsed_start_seconds,
      elapsedEndSeconds: row.elapsed_end_seconds,
      allowOverrun: row.allow_overrun === 1,
      format: row.format,
      thresholds: parseJson<TimerThreshold[]>(row.thresholds_json),
      order: row.order_index,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  },

  upsertTimerRows(rows: readonly Timer[] | undefined): void {
    if (!rows || rows.length === 0) return;
    const upsert = this.db.prepare(
      SQL.upsertTimers
    );
    for (const row of rows) {
      upsert.run(
        row.id, row.name, row.kind, row.durationSeconds, row.targetTime,
        row.elapsedStartSeconds, row.elapsedEndSeconds, row.allowOverrun ? 1 : 0, row.format,
        JSON.stringify(row.thresholds), row.order, row.createdAt, row.updatedAt,
      );
    }
  },
});
