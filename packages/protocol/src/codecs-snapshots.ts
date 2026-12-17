// App snapshot and snapshot patch shape checks.

import type { AppSnapshot } from './rpc-results';
import { child, describe, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
import type { CodecContext } from './codec-core';
import { expectArray, expectBoolean, expectEnum, expectFiniteNumber, expectString } from './codecs-primitives';
import { decodeOverlayAnimation, decodeSlideBackground, decodeSlideElement } from './codecs-slides';
import { ITEM_TYPES } from './codecs-bundles';
import { decodeCuePayload, decodePlaybackSchedule } from './codecs-automation';
import { decodeSlideTag, decodeTimer } from './codecs-rpc-inputs';


// ---------------------------------------------------------------------------
// Full-state snapshot restore (restoreFromSnapshot)
// ---------------------------------------------------------------------------

// #219 item-model refactor decision D4/D5: `libraries`/`libraryBundles`/
// `collections` are gone — playlists ship as two ordinary flat-row families
// (`playlists`, `playlistEntries`) like every other table, not a derived
// tree. `themes` splits into three per-owner arrays (decision D2).
const APP_SNAPSHOT_ARRAY_FIELDS = [
  'presentations',
  'lyrics',
  'slides',
  'slideElements',
  'mediaAssets',
  'overlays',
  'presentationThemes',
  'lyricThemes',
  'overlayThemes',
  'stages',
  'playlists',
  'playlistEntries',
  'cues',
  'macros',
  'triggerBindings',
  'playbackSchedules',
  'slideTags',
  'timers',
] as const;

/**
 * Expected primitive kind for a snapshot row field, keyed by **field name
 * across every family** rather than per entity.
 *
 * This is deliberately not a per-family field spec. Issue #150's fixed
 * decisions forbid mirroring internal domain types at this boundary, and
 * sixteen hand-written per-entity decoders would be exactly that mirror — a
 * second copy of `app/core/domain` to keep in sync. What this map encodes
 * instead is the naming convention the domain families already share: `order`
 * and `zIndex` are numbers wherever they appear, `createdAt` and every
 * `*Id` are strings, `enabled` and `loopEnabled` are booleans. It is checked
 * against every family uniformly, so it grows only when a genuinely new field
 * name enters the domain, and no family can drift away from it silently.
 *
 * Fields whose value is structured (`payload`, `background`, `elements`,
 * `animation`, `config`, `cues`, `reference`) are absent here on purpose:
 * those already have owning decoders, and `checkSnapshotRow` routes to them.
 */
const SNAPSHOT_ROW_FIELD_KINDS: Readonly<Record<string, 'string' | 'number' | 'boolean'>> = {
  // Identity and free text
  id: 'string',
  name: 'string',
  title: 'string',
  description: 'string',
  notes: 'string',
  text: 'string',
  src: 'string',
  thumbnailSrc: 'string',
  colorKey: 'string',
  icon: 'string',
  label: 'string',
  createdAt: 'string',
  updatedAt: 'string',
  // Discriminants and enum-valued columns. Checked as strings only: the
  // *allowed values* are each family's own business, and several are already
  // enforced by the structured decoders below or by the database schema.
  type: 'string',
  kind: 'string',
  layer: 'string',
  backgroundSource: 'string',
  blankSlideMode: 'string',
  scopeLevel: 'string',
  onScopeExit: 'string',
  failurePolicy: 'string',
  triggerType: 'string',
  targetType: 'string',
  // Foreign keys and owner pointers
  slideId: 'string',
  playlistId: 'string',
  macroId: 'string',
  cueId: 'string',
  themeId: 'string',
  presentationThemeId: 'string',
  lyricThemeId: 'string',
  overlayThemeId: 'string',
  overlayId: 'string',
  stageId: 'string',
  assetId: 'string',
  presentationId: 'string',
  lyricId: 'string',
  tagId: 'string',
  sourceId: 'string',
  targetId: 'string',
  sourceThemeElementId: 'string',
  audioAssetId: 'string',
  // Geometry, ordering, and timings
  order: 'number',
  orderIndex: 'number',
  x: 'number',
  y: 'number',
  width: 'number',
  height: 'number',
  duration: 'number',
  rotation: 'number',
  opacity: 'number',
  zIndex: 'number',
  delayBeforeMs: 'number',
  delayAfterMs: 'number',
  durationMs: 'number',
  autoClearDurationMs: 'number',
  loopCount: 'number',
  codec: 'string',
  // Timers (ADR-0042)
  durationSeconds: 'number',
  targetTime: 'string',
  elapsedStartSeconds: 'number',
  elapsedEndSeconds: 'number',
  format: 'string',
  // Flags
  enabled: 'boolean',
  loopEnabled: 'boolean',
  allowOverrun: 'boolean',
};

/**
 * Checks the primitive fields of one snapshot row against
 * `SNAPSHOT_ROW_FIELD_KINDS`.
 *
 * Two deliberate leniencies, both chosen so this pass can only ever *narrow*
 * what is accepted and can never reject a snapshot today's code accepts:
 *
 * - **An unrecognized field name is ignored.** A field this map has not heard
 *   of is not this map's business; failing on it would make adding a domain
 *   field a breaking change to undo/redo.
 * - **`null` and `undefined` always pass.** Which fields are nullable or
 *   optional varies per family (`themeId` is optional on Presentation/Lyric,
 *   the seven owner FKs on `Slide` are null for all but one,
 *   `loopCount: number | null` means "loop forever"), and encoding that here
 *   would be the per-family
 *   mirror this map exists to avoid. Getting it wrong in the strict direction
 *   would reject legitimate snapshots — the failure mode that took undo/redo
 *   out entirely before this change.
 *
 * What is left is the case that actually corrupts data: a field that is
 * *present with a value of the wrong type*. SQLite column affinity silently
 * coerces many of those rather than rejecting them (a string in an INTEGER
 * column, a number in a TEXT column), so they survive the restore transaction
 * and persist as corrupt rows.
 */
function checkSnapshotRowFields(row: Record<string, unknown>, context: CodecContext): void {
  for (const [field, value] of Object.entries(row)) {
    const kind = SNAPSHOT_ROW_FIELD_KINDS[field];
    if (kind === undefined) continue;
    if (value === null || value === undefined) continue;

    if (kind === 'string') expectString(value, context, field);
    else if (kind === 'number') expectFiniteNumber(value, context, field);
    else expectBoolean(value, context, field);
  }
}

/** A structured field on a row, delegated to the decoder that already owns it. */
function checkSnapshotRowStructure(field: string, row: Record<string, unknown>, context: CodecContext): void {
  switch (field) {
    case 'slideElements':
      // The element decoder already validates base fields plus the payload
      // variant for the element's own `type`, recursing into group children.
      decodeSlideElement(row, context);
      return;
    case 'slides':
      if (row.kind === 'talk' || row.kind === 'talkTheme') {
        fail(child(context, 'kind'), `unsupported slide kind ${JSON.stringify(row.kind)}`);
      }
      if (row.background !== null && row.background !== undefined) {
        decodeSlideBackground(row.background, child(context, 'background'));
      }
      return;
    case 'playlistEntries':
      if (row.kind === 'item') {
        if (!isRecord(row.reference)) fail(child(context, 'reference'), 'must be an object');
        rejectUnknownKeys(row.reference, child(context, 'reference'), ['type', 'id']);
        expectEnum(row.reference.type, child(context, 'reference'), 'type', ITEM_TYPES);
        expectString(row.reference.id, child(context, 'reference'), 'id');
      }
      return;
    case 'presentationThemes':
    case 'lyricThemes':
    case 'overlayThemes':
    case 'stages':
    case 'overlays': {
      if (row.background !== null && row.background !== undefined) {
        decodeSlideBackground(row.background, child(context, 'background'));
      }
      const elements = expectArray(row.elements, context, 'elements');
      elements.forEach((element, index) => {
        decodeSlideElement(element, child(context, `elements[${index}]`));
      });
      if (field === 'overlays' && row.animation !== undefined) {
        decodeOverlayAnimation(row.animation, child(context, 'animation'));
      }
      return;
    }
    case 'cues':
      decodeCuePayload(row.payload, child(context, 'payload'));
      return;
    case 'macros': {
      const cues = expectArray(row.cues, context, 'cues');
      cues.forEach((macroCue, index) => {
        const cueContext = child(context, `cues[${index}]`);
        if (!isRecord(macroCue)) fail(cueContext, 'must be an object');
        checkSnapshotRowFields(macroCue, cueContext);
        // A MacroCue embeds the full cue it steps through.
        if (!isRecord(macroCue.cue)) fail(child(cueContext, 'cue'), 'must be an object');
        checkSnapshotRowFields(macroCue.cue, child(cueContext, 'cue'));
        decodeCuePayload(macroCue.cue.payload, child(cueContext, 'cue.payload'));
      });
      return;
    }
    case 'triggerBindings':
      // `config: Record<string, unknown>` is deliberately open — its shape is
      // the trigger's business, not the boundary's. Only the container type is
      // asserted, since a non-object reaches the persistence layer as one.
      if (row.config !== null && row.config !== undefined && !isRecord(row.config)) {
        fail(child(context, 'config'), `must be an object, got ${describe(row.config)}`);
      }
      return;
    case 'playbackSchedules': {
      // The single reusable schedule decoder: structural only, so stale
      // references (deleted slides/items/assets) still decode here and only
      // fail the strict new-save checks in the repository.
      decodePlaybackSchedule(row, context);
      return;
    }
    case 'slideTags': {
      decodeSlideTag(row, context);
      return;
    }
    case 'timers': {
      // Full-row decode (not just thresholds): `kind`/`format` are only
      // type-checked as strings by `checkSnapshotRowFields` above, so the
      // enum membership check lives here, same as every other structured
      // family in this switch.
      decodeTimer(row, context);
      return;
    }
    default:
      return;
  }
}

/**
 * Validates a full-state snapshot before `restoreFromSnapshot` clears and
 * repopulates every application table — the destructive side effect this
 * boundary exists to run before.
 *
 * Depth (issue #224, deepening #150's shallow pass). Three layers, none of
 * which mirrors a domain type:
 *
 * 1. Every entity array named in `AppSnapshot` must be present and hold
 *    objects; flat-row families must carry a string `id` (as before).
 * 2. Every recognized primitive field on every row is type-checked against
 *    `SNAPSHOT_ROW_FIELD_KINDS`, a convention map shared by all families.
 * 3. Structured fields are delegated to the decoders that already own them —
 *    `decodeSlideElement` (which validates the payload variant against the
 *    element's own `type`), `decodeSlideBackground`, `decodeOverlayAnimation`,
 *    `decodeCuePayload`.
 *
 * On the destructive-transaction framing: `restoreFromSnapshot` wraps its
 * deletes and inserts in a single `db.transaction(...)`, so a row that makes
 * `.run()` throw rolls the deletes back and does not destroy data. The risk
 * this closes is therefore **silent corruption**, not data loss: SQLite column
 * affinity coerces rather than rejects many wrong-typed bindings (a numeric
 * string into an INTEGER column, a number into a TEXT column), and structured
 * fields are `JSON.stringify`-ed, so a malformed payload persists intact and
 * only fails much later on read. Those survive the transaction. Validating
 * here also turns an opaque mid-transaction SQLite `TypeError` into a boundary
 * error naming the exact row and field.
 */
export function decodeAppSnapshotShape(value: unknown, context: CodecContext): AppSnapshot {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, APP_SNAPSHOT_ARRAY_FIELDS);

  for (const field of APP_SNAPSHOT_ARRAY_FIELDS) {
    const raw = (value as Record<string, unknown>)[field];
    // `playbackSchedules` is optional for backward compatibility: snapshots
    // persisted or serialized before the schedule family existed carry no
    // such key, and must still decode (as an empty schedule list) rather
    // than failing the restore.
    const items = (field === 'playbackSchedules' || field === 'slideTags' || field === 'timers') && raw === undefined
      ? []
      : expectArray(raw, context, field);

    items.forEach((item, index) => {
      const itemContext = child(context, `${field}[${index}]`);

      if (!isRecord(item)) fail(itemContext, 'must be an object');
      if ('talkId' in item) fail(child(itemContext, 'talkId'), 'unknown field');
      if ('talkThemeId' in item) fail(child(itemContext, 'talkThemeId'), 'unknown field');
      expectString(item.id, itemContext, 'id');
      checkSnapshotRowFields(item, itemContext);
      checkSnapshotRowStructure(field, item, itemContext);
    });
  }

  return promoteValidated<AppSnapshot>({ playbackSchedules: [], slideTags: [], timers: [], ...(value as object) });
}

/**
 * Validates a partial snapshot patch before `applySnapshotPatch` mutates only
 * the tables named on the wire payload. Unlike `decodeAppSnapshotShape`, this
 * only walks tables actually present in `upserts`/`deletes`; missing table keys
 * mean "no change".
 */
export function decodeSnapshotPatchShape(
  value: unknown,
  context: CodecContext,
): import('./snapshot-patch').SnapshotPatch {
  if (!isRecord(value)) fail(context, 'must be an object');
  expectFiniteNumber(value.version, context, 'version');

  const upserts = value.upserts;
  if (!isRecord(upserts)) fail(context, 'upserts must be an object');

  const deletes = value.deletes;
  if (!isRecord(deletes)) fail(context, 'deletes must be an object');

  rejectUnknownKeys(value, context, ['version', 'upserts', 'deletes']);
  rejectUnknownKeys(upserts, child(context, 'upserts'), APP_SNAPSHOT_ARRAY_FIELDS);
  rejectUnknownKeys(deletes, child(context, 'deletes'), APP_SNAPSHOT_ARRAY_FIELDS);

  for (const field of APP_SNAPSHOT_ARRAY_FIELDS) {
    const upsertRows = upserts[field];
    if (upsertRows !== undefined) {
      const items = expectArray(upsertRows, child(context, 'upserts'), field);
      items.forEach((item, index) => {
        const itemContext = child(context, `upserts.${field}[${index}]`);
        if (!isRecord(item)) fail(itemContext, 'must be an object');
        if ('talkId' in item) fail(child(itemContext, 'talkId'), 'unknown field');
        if ('talkThemeId' in item) fail(child(itemContext, 'talkThemeId'), 'unknown field');
        expectString(item.id, itemContext, 'id');
        checkSnapshotRowFields(item, itemContext);
        checkSnapshotRowStructure(field, item, itemContext);
      });
    }

    const deletedIds = deletes[field];
    if (deletedIds !== undefined) {
      const ids = expectArray(deletedIds, child(context, 'deletes'), field);
      ids.forEach((id, index) => {
        expectString(id, child(context, `deletes.${field}[${index}]`), 'value');
      });
    }
  }

  return promoteValidated<import('./snapshot-patch').SnapshotPatch>(value);
}