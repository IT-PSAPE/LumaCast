// Managed-media capability boundary (issue #159, parent #119).
//
// The renderer must never be handed a persisted filesystem path. Every
// managed media source that leaves main is replaced by an opaque, scoped
// **managed media id**, and the privileged `cast-media:` scheme resolves that
// id back to a path server-side. The renderer therefore holds a capability
// (an unguessable reference main issued for one declared media use) instead of
// a location it could edit into a different location.
//
// Storage keeps durable library references and legacy encoded paths on
// assets, backgrounds and element payloads. Main uses the stored source for
// broken-source detection, deck-bundle export/relink and import deduplication.
// Managed ids are session-scoped capabilities, not durable identifiers, so
// persisting them would be wrong on its own terms (they would not survive a
// restart, a backup, or a bundle export). The translation therefore happens at
// the main <-> renderer boundary, in both directions:
//
//   - outbound (`maskManagedMediaResult`): stored source -> `cast-media://<id>`
//   - inbound  (`resolveManagedMediaArgs`): `cast-media://<id>` -> stored source
//
// Inbound resolution returns the *byte-identical* stored string, which is what
// keeps undo/redo (`restoreFromSnapshot`, which diffs a renderer-held snapshot
// against the database) from seeing a spurious change on every media row.
//
// Import and replacement take a raw `cast-media://<encoded path>` only when
// main recorded the same path from a picker or preload's dropped File.
// Other renderer edits must use the managed URL returned after import.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { MediaAsset, Slide, SlideBackground, SlideElement } from '@lumacast/composition';
import type { PlaybackSchedule } from '@lumacast/automation';
import type { AppSnapshot, RpcOperations, SnapshotPatch, StoredPlaybackSchedule } from '@lumacast/protocol';
import { isMediaLibraryReference, resolveLocalMediaSourcePath } from './media-source-path';
import type { PathGrantRegistry } from './path-grants';

/**
 * The declared media use a grant is issued for. Taken from the entity that
 * carried the source outbound (`MediaAsset.type`, `SlideBackground.type`, or
 * the image/video element's `type`) — never from renderer input.
 */
export type ManagedMediaUse = 'image' | 'video' | 'audio';

export const MANAGED_MEDIA_SCHEME = 'cast-media:';
const MANAGED_MEDIA_URL_PREFIX = `${MANAGED_MEDIA_SCHEME}//`;

// A managed media id is exactly `m` + 32 lowercase hex characters. Two
// properties matter:
//   1. It is URL-safe by construction, so `cast-media://<id>` needs no
//      escaping and has no alternate encodings to normalize away.
//   2. It cannot be confused with the percent-encoded path form the database
//      stores: an encoded absolute path always contains `%` (`%2F` on POSIX,
//      `%3A`/`%5C` on Windows) or a separator, and this pattern admits
//      neither. That is what lets the inbound transform tell a managed
//      capability apart from a short-lived import path without a second
//      scheme or a marker field.
const MANAGED_MEDIA_ID_PATTERN = /^m[0-9a-f]{32}$/;

/** Every way resolution can fail. Carries no path information by design. */
export type ManagedMediaFailure =
  | 'malformed-id'
  | 'unsupported-scheme'
  | 'unknown-id'
  | 'revoked-id'
  | 'ungranted-path'
  | 'use-mismatch';

export type ManagedMediaResolution =
  | {
    ok: true;
    id: string;
    /** The use this grant was declared for. */
    use: ManagedMediaUse;
    /** The stored source string, byte-identical to what the database holds. */
    source: string;
    /** The absolute, normalized filesystem path the grant points at. */
    filePath: string;
    /** The managed URL for this grant, standards-correct and fully encoded. */
    url: string;
  }
  | { ok: false; reason: ManagedMediaFailure };

/**
 * Failed renderer lookups report only the reason. No path or id is echoed.
 */
export class ManagedMediaError extends Error {
  readonly reason: ManagedMediaFailure;

  constructor(reason: ManagedMediaFailure) {
    super(`Unresolvable managed media reference (${reason})`);
    this.name = 'ManagedMediaError';
    this.reason = reason;
  }
}

interface ManagedMediaGrant {
  id: string;
  use: ManagedMediaUse;
  source: string;
  filePath: string;
}

function grantKey(source: string, use: ManagedMediaUse): string {
  return `${use}\0${source}`;
}

/** `cast-media://<id>`. `encodeURIComponent` is identity for the id charset. */
export function managedMediaUrl(id: string): string {
  return `${MANAGED_MEDIA_URL_PREFIX}${encodeURIComponent(id)}`;
}

type ParsedReference = { ok: true; id: string } | { ok: false; reason: ManagedMediaFailure };

/**
 * Parses a renderer-supplied reference — either a bare managed id or a full
 * `cast-media://<id>` URL — into an id, rejecting everything else.
 *
 * Traversal segments (`..`), separators (`/`, `\`) and their encoded forms
 * (`%2F`, `%5C`, `%2E%2E`, and any double-encoding of them) all fail the id
 * pattern and are reported as `malformed-id`; there is no path parsing here to
 * confuse, because a managed reference never contains a path. Any other
 * scheme (`file:`, `blob:`, `http:`, `javascript:`) is `unsupported-scheme`.
 */
export function parseManagedMediaReference(reference: string): ParsedReference {
  if (!reference) return { ok: false, reason: 'malformed-id' };

  let candidate = reference;
  const schemeEnd = reference.indexOf('://');
  if (schemeEnd >= 0) {
    if (reference.slice(0, schemeEnd + 1) !== MANAGED_MEDIA_SCHEME) {
      return { ok: false, reason: 'unsupported-scheme' };
    }
    candidate = reference.slice(MANAGED_MEDIA_URL_PREFIX.length);
  } else if (reference.includes(':')) {
    // `blob:…`, `data:…`, `javascript:…`, `file:/…` — schemes without an
    // authority. Rejected on the scheme, before anything looks at the rest.
    return { ok: false, reason: 'unsupported-scheme' };
  }

  // Chromium may present an authority-only URL with a trailing slash.
  if (candidate.endsWith('/')) candidate = candidate.slice(0, -1);
  // Case-fold defensively: the id charset is lowercase hex, and a future
  // `standard: true` scheme registration would lowercase the authority.
  if (!MANAGED_MEDIA_ID_PATTERN.test(candidate.toLowerCase())) {
    return { ok: false, reason: 'malformed-id' };
  }

  return { ok: true, id: candidate.toLowerCase() };
}

/**
 * True when a string is shaped like a managed capability URL. Import paths
 * require a separate picker or drop grant.
 */
export function looksLikeManagedMediaReference(value: string): boolean {
  if (!value.startsWith(MANAGED_MEDIA_URL_PREFIX)) return false;
  return parseManagedMediaReference(value).ok;
}

/**
 * `image` grants and timed-media (`video`/`audio`) grants are separate
 * families. Within the timed-media family the distinction is not enforceable
 * and must not be: an `<audio>` element is a legitimate consumer of a video
 * container's audio track, and the app plays audio assets through `<audio>`
 * and video assets through `<video>` interchangeably in the playback layer.
 * What is rejected is cross-family use — fetching an image grant as a media
 * stream, or a media grant as an image.
 */
function isCompatibleUse(granted: ManagedMediaUse, intended: ManagedMediaUse): boolean {
  if (granted === intended) return true;
  return granted !== 'image' && intended !== 'image';
}

/**
 * Normalizes a stored source into the absolute path a grant may point at, or
 * null when the source is not path-bearing at all (`blob:`, `http(s):`, a
 * relative string, empty). `path.resolve` + `path.normalize` already collapse
 * traversal; the explicit `..` check is a second, cheap assertion that no
 * segment survived, since this is the one place a path enters the registry.
 */
function normalizeGrantablePath(source: string): string | null {
  const localPath = resolveLocalMediaSourcePath(source);
  if (!localPath) return null;

  const normalized = path.normalize(path.resolve(localPath));
  if (!path.isAbsolute(normalized)) return null;
  if (normalized.split(/[\\/]/).includes('..')) return null;
  return normalized;
}

/**
 * Main-owned, session-scoped registry of managed media capabilities.
 *
 * Grants are keyed by `(declared use, stored source string)`, not by resolved
 * path: the stored string is what inbound resolution has to hand back
 * byte-identically, so two stored spellings of the same file deliberately get
 * two grants rather than collapsing onto whichever spelling was seen first.
 */
export class ManagedMediaRegistry {
  #grantsById = new Map<string, ManagedMediaGrant>();
  #idsByGrantKey = new Map<string, string>();
  #revokedIds = new Set<string>();

  /**
   * Issues (or reuses) the capability for a stored source and declared use.
   * Returns null when the source is not path-bearing, in which case the
   * caller leaves the value alone — there is no path to hide.
   */
  grant(source: string, use: ManagedMediaUse): string | null {
    const filePath = normalizeGrantablePath(source);
    if (!filePath) return null;

    const key = grantKey(source, use);
    const existingId = this.#idsByGrantKey.get(key);
    if (existingId) return existingId;

    const id = `m${randomBytes(16).toString('hex')}`;
    this.#grantsById.set(id, { id, use, source, filePath });
    this.#idsByGrantKey.set(key, id);
    return id;
  }

  /**
   * The resolver: one managed reference plus the intended media use.
   * `intendedUse` is null only for callers that genuinely cannot know it (a
   * protocol request whose `Sec-Fetch-Dest` is absent or not a media
   * destination); every other caller passes the use it intends and gets
   * `use-mismatch` when the grant was declared for the other family.
   */
  resolve(reference: string, intendedUse: ManagedMediaUse | null = null): ManagedMediaResolution {
    const parsed = parseManagedMediaReference(reference);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };

    // Revoked before unknown: a capability that was withdrawn reports that it
    // was withdrawn, rather than being indistinguishable from a guess.
    if (this.#revokedIds.has(parsed.id)) return { ok: false, reason: 'revoked-id' };

    const grant = this.#grantsById.get(parsed.id);
    if (!grant) return { ok: false, reason: 'unknown-id' };

    if (intendedUse && !isCompatibleUse(grant.use, intendedUse)) {
      return { ok: false, reason: 'use-mismatch' };
    }

    return {
      ok: true,
      id: grant.id,
      use: grant.use,
      source: grant.source,
      filePath: grant.filePath,
      url: managedMediaUrl(grant.id),
    };
  }

  /** Withdraws one capability. Returns false for an unparseable reference. */
  revoke(reference: string): boolean {
    const parsed = parseManagedMediaReference(reference);
    if (!parsed.ok) return false;

    const grant = this.#grantsById.get(parsed.id);
    if (grant) {
      this.#grantsById.delete(grant.id);
      this.#idsByGrantKey.delete(grantKey(grant.source, grant.use));
    }
    this.#revokedIds.add(parsed.id);
    return true;
  }

  /**
   * Withdraws every capability issued so far. Used when the project's entire
   * media inventory is replaced under the renderer (project recovery swaps the
   * database file), so no id minted from the pre-recovery project keeps
   * resolving. The revoked-id set is retained on purpose — a withdrawn
   * capability must stay distinguishable from an unknown one for the rest of
   * the session.
   */
  revokeAll(): void {
    for (const id of this.#grantsById.keys()) this.#revokedIds.add(id);
    this.#grantsById.clear();
    this.#idsByGrantKey.clear();
  }

  revokeGrant(source: string, use: ManagedMediaUse): boolean {
    const existingId = this.#idsByGrantKey.get(grantKey(source, use));
    if (!existingId) return false;
    return this.revoke(existingId);
  }

  /** A backup can refer to the exact legacy source already granted to this session. */
  hasGrantedSource(source: string): boolean {
    return (['image', 'video', 'audio'] as const).some((use) => this.#idsByGrantKey.has(grantKey(source, use)));
  }

  /** Test/diagnostic hook: number of live (non-revoked) capabilities. */
  get size(): number {
    return this.#grantsById.size;
  }
}

/**
 * The process-wide registry. Main is the only process that can reach it; the
 * renderer only ever sees ids it produced.
 */
export const managedMediaRegistry = new ManagedMediaRegistry();

export function resolveManagedMedia(
  reference: string,
  intendedUse: ManagedMediaUse | null = null,
): ManagedMediaResolution {
  return managedMediaRegistry.resolve(reference, intendedUse);
}

export function revokeAllManagedMedia(): void {
  managedMediaRegistry.revokeAll();
}

export function revokeManagedMediaSource(source: string, use: ManagedMediaUse): boolean {
  return managedMediaRegistry.revokeGrant(source, use);
}

// ─── Outbound: stored source -> managed capability ──────────────────────────

/**
 * Replaces one stored source with its managed URL.
 *
 * - Not path-bearing (`blob:`, `http(s):`, relative, empty): returned
 *   unchanged. There is nothing to disclose, and rewriting it would change
 *   behavior for values the renderer already handles as-is.
 * - Path-bearing but ungrantable: returned as the empty string, which is how
 *   the renderer already represents "no media source". A path never leaks
 *   through this function.
 */
export function maskManagedMediaSource(source: string, use: ManagedMediaUse): string {
  if (!source) return source;
  if (looksLikeManagedMediaReference(source)) return source;
  if (!resolveLocalMediaSourcePath(source)) return source;

  const id = managedMediaRegistry.grant(source, use);
  if (!id) return '';
  return managedMediaUrl(id);
}

function maskBackground(background: SlideBackground | null | undefined): SlideBackground | null | undefined {
  if (!background) return background;
  if (background.type !== 'image' && background.type !== 'video') return background;

  const src = maskManagedMediaSource(background.src, background.type);
  return src === background.src ? background : { ...background, src };
}

// The payload union is read structurally here (one field, by name) rather than
// narrowed per variant: masking cares only about `src` on image/video and
// `children` on group, and re-narrowing the whole union would add nothing.
function payloadFields(payload: SlideElement['payload']): Record<string, unknown> {
  return payload as unknown as Record<string, unknown>;
}

function withPayloadFields(element: SlideElement, fields: Record<string, unknown>): SlideElement {
  return { ...element, payload: fields as unknown as SlideElement['payload'] };
}

function maskElement(element: SlideElement): SlideElement {
  const fields = payloadFields(element.payload);

  if (element.type === 'group') {
    const children = fields.children;
    if (!Array.isArray(children)) return element;
    const nested = (children as SlideElement[]).map(maskElement);
    if (nested.every((child, index) => child === children[index])) return element;
    return withPayloadFields(element, { ...fields, children: nested });
  }

  if (element.type !== 'image' && element.type !== 'video') return element;
  if (typeof fields.src !== 'string') return element;

  const src = maskManagedMediaSource(fields.src, element.type);
  if (src === fields.src) return element;
  return withPayloadFields(element, { ...fields, src });
}

function maskMediaAsset(asset: MediaAsset): MediaAsset {
  const src = maskManagedMediaSource(asset.src, asset.type);
  const thumbnailSrc = typeof asset.thumbnailSrc === 'string'
    ? maskManagedMediaSource(asset.thumbnailSrc, 'image')
    : asset.thumbnailSrc;
  if (src === asset.src && thumbnailSrc === asset.thumbnailSrc) return asset;
  return { ...asset, src, thumbnailSrc };
}

function maskSlide(slide: Slide): Slide {
  const background = maskBackground(slide.background);
  return background === slide.background ? slide : { ...slide, background };
}

/** Themes, overlays and stages all carry a background plus owned elements. */
interface CompositionEntity {
  background?: SlideBackground | null;
  elements: SlideElement[];
}

function maskComposition<T extends CompositionEntity>(entity: T): T {
  const background = maskBackground(entity.background);
  const elements = entity.elements.map(maskElement);
  const elementsChanged = elements.some((element, index) => element !== entity.elements[index]);
  if (background === entity.background && !elementsChanged) return entity;
  return { ...entity, background, elements } as T;
}

function mapChanged<T>(items: T[] | undefined, map: (item: T) => T): T[] | undefined {
  if (!items) return items;
  const mapped = items.map(map);
  return mapped.some((item, index) => item !== items[index]) ? mapped : items;
}

function hasOwnKey(object: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** The renderer saves a schedule back by spreading its row, and the save contract has no timestamps. */
function withoutScheduleTimestamps(schedule: StoredPlaybackSchedule): StoredPlaybackSchedule {
  if (!hasOwnKey(schedule, 'createdAt') && !hasOwnKey(schedule, 'updatedAt')) return schedule;
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = schedule;
  return rest as PlaybackSchedule;
}

export function maskAppSnapshot(snapshot: AppSnapshot): AppSnapshot {
  const playbackSchedules = mapChanged(snapshot.playbackSchedules, withoutScheduleTimestamps);
  return {
    ...snapshot,
    ...(playbackSchedules ? { playbackSchedules } : {}),
    mediaAssets: mapChanged(snapshot.mediaAssets, maskMediaAsset) ?? snapshot.mediaAssets,
    slides: mapChanged(snapshot.slides, maskSlide) ?? snapshot.slides,
    slideElements: mapChanged(snapshot.slideElements, maskElement) ?? snapshot.slideElements,
    presentationThemes: mapChanged(snapshot.presentationThemes, maskComposition) ?? snapshot.presentationThemes,
    lyricThemes: mapChanged(snapshot.lyricThemes, maskComposition) ?? snapshot.lyricThemes,
    overlayThemes: mapChanged(snapshot.overlayThemes, maskComposition) ?? snapshot.overlayThemes,
    overlays: mapChanged(snapshot.overlays, maskComposition) ?? snapshot.overlays,
    stages: mapChanged(snapshot.stages, maskComposition) ?? snapshot.stages,
  };
}

export function maskSnapshotPatch(patch: SnapshotPatch): SnapshotPatch {
  const { upserts } = patch;
  let nextUpserts = upserts;

  const assignMasked = <K extends keyof SnapshotPatch['upserts']>(
    key: K,
    map: (item: NonNullable<SnapshotPatch['upserts'][K]>[number]) => NonNullable<SnapshotPatch['upserts'][K]>[number],
  ) => {
    if (!hasOwnKey(upserts, key)) return;
    const current = upserts[key];
    const masked = mapChanged(current, map as (item: NonNullable<SnapshotPatch['upserts'][K]>[number]) => NonNullable<SnapshotPatch['upserts'][K]>[number]);
    if (masked === current) return;
    if (nextUpserts === upserts) nextUpserts = { ...upserts };
    nextUpserts[key] = masked as SnapshotPatch['upserts'][K];
  };

  assignMasked('mediaAssets', maskMediaAsset);
  assignMasked('slides', maskSlide);
  assignMasked('slideElements', maskElement);
  assignMasked('presentationThemes', maskComposition);
  assignMasked('lyricThemes', maskComposition);
  assignMasked('overlayThemes', maskComposition);
  assignMasked('overlays', maskComposition);
  assignMasked('stages', maskComposition);
  assignMasked('playbackSchedules', withoutScheduleTimestamps);

  if (nextUpserts === upserts) return patch;

  return {
    ...patch,
    upserts: nextUpserts,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function isSnapshotPatchLike(value: Record<string, unknown>): boolean {
  return typeof value.version === 'number' && isPlainObject(value.upserts) && isPlainObject(value.deletes);
}

function isAppSnapshotLike(value: Record<string, unknown>): boolean {
  return Array.isArray(value.mediaAssets) && Array.isArray(value.slideElements) && Array.isArray(value.slides);
}

/**
 * Masks every media-bearing RPC result shape. Deliberately structural and
 * closed: `SnapshotPatch`, `AppSnapshot`, and the wrappers that nest them
 * (`{ itemId, patch }` from deck creation/duplication, `{ snapshot,
 * retainedDatabasePath }` from project recovery, `{ snapshot, patch, pending }`
 * from a bundle import, and session changes). Everything else is returned
 * untouched, so results that legitimately carry a main-side path — the
 * export/import dialog paths, `obsGetCurrentLogPath`, the retained
 * pre-recovery database path, deck-bundle manifest media references shown in
 * the relink UI — keep working exactly as before. Those are separate,
 * user-initiated capabilities, not managed media (see the module header).
 */
export function maskManagedMediaResult(result: unknown): unknown {
  if (!isPlainObject(result)) return result;

  if (isSnapshotPatchLike(result)) return maskSnapshotPatch(result as unknown as SnapshotPatch);
  if (isAppSnapshotLike(result)) return maskAppSnapshot(result as unknown as AppSnapshot);

  // An import answers with both, so neither check may end the search.
  let masked = result;
  if (isPlainObject(result.patch) && isSnapshotPatchLike(result.patch)) {
    masked = { ...masked, patch: maskSnapshotPatch(result.patch as unknown as SnapshotPatch) };
  }
  if (isPlainObject(result.snapshot) && isAppSnapshotLike(result.snapshot)) {
    masked = { ...masked, snapshot: maskAppSnapshot(result.snapshot as unknown as AppSnapshot) };
  }

  return masked;
}

// ─── Inbound: managed capability -> stored source ───────────────────────────

type InboundMediaPolicy = 'managed' | 'backup' | PathGrantRegistry;

/** A stored source this project, or an earlier read of it, already had. */
export function isGrantedMediaSource(source: string): boolean {
  return managedMediaRegistry.hasGrantedSource(source);
}

/** Only the import handlers may receive a picked file, and they adopt it immediately. */
export function resolveManagedMediaSource(value: string, policy: InboundMediaPolicy = 'managed'): string {
  if (looksLikeManagedMediaReference(value)) {
    const resolved = managedMediaRegistry.resolve(value);
    if (!resolved.ok) throw new ManagedMediaError(resolved.reason);
    return resolved.source;
  }
  if (!/^(?:cast-media|file):/i.test(value) && !path.isAbsolute(value)) return value;

  // Backups store durable sources. Only library filenames and exact sources
  // already known to main can be restored without granting a new local file.
  if (policy === 'backup' && (isMediaLibraryReference(value) || managedMediaRegistry.hasGrantedSource(value))) {
    return value;
  }
  if (typeof policy === 'object' && value.startsWith(MANAGED_MEDIA_URL_PREFIX)) {
    // A picker encodes exactly once. Pass the checked absolute path to the
    // importer so legacy double decoding cannot reinterpret a literal '%xx'.
    let selected: string;
    try {
      selected = decodeURIComponent(value.slice(MANAGED_MEDIA_URL_PREFIX.length));
    } catch {
      throw new ManagedMediaError('malformed-id');
    }
    if (path.isAbsolute(selected) && path.resolve(selected) === selected && policy.isGranted('replacement-media', selected)) {
      return selected;
    }
  }
  throw new ManagedMediaError('ungranted-path');
}

function stripRendererThumbnailSrcFromPatch(patch: SnapshotPatch): SnapshotPatch {
  if (!patch.upserts.mediaAssets) return patch;
  const mediaAssets = patch.upserts.mediaAssets.map((asset) => {
    if (!Object.hasOwn(asset, 'thumbnailSrc')) return asset;
    return { ...asset, thumbnailSrc: undefined };
  });
  if (mediaAssets.every((asset, index) => asset === patch.upserts.mediaAssets?.[index])) return patch;
  return {
    ...patch,
    upserts: {
      ...patch.upserts,
      mediaAssets,
    },
  };
}

function stripRendererThumbnailSrcFromSnapshot(snapshot: AppSnapshot): AppSnapshot {
  const mediaAssets = snapshot.mediaAssets.map((asset) => {
    if (!Object.hasOwn(asset, 'thumbnailSrc')) return asset;
    return { ...asset, thumbnailSrc: undefined };
  });
  return mediaAssets.every((asset, index) => asset === snapshot.mediaAssets[index])
    ? snapshot
    : { ...snapshot, mediaAssets };
}

function stripRendererThumbnailSrc(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  if (isSnapshotPatchLike(value)) return stripRendererThumbnailSrcFromPatch(value as unknown as SnapshotPatch);
  if (isAppSnapshotLike(value)) return stripRendererThumbnailSrcFromSnapshot(value as unknown as AppSnapshot);
  if (isPlainObject(value.patch) && isSnapshotPatchLike(value.patch)) {
    return {
      ...value,
      patch: stripRendererThumbnailSrcFromPatch(value.patch as unknown as SnapshotPatch),
    };
  }
  if (isPlainObject(value.snapshot) && isAppSnapshotLike(value.snapshot)) {
    return {
      ...value,
      snapshot: stripRendererThumbnailSrcFromSnapshot(value.snapshot as unknown as AppSnapshot),
    };
  }
  return value;
}

// Backup rows store backgrounds and element payloads as serialized JSON.
// Preserve their exact bytes unless a managed URL actually needs translation.
function resolveBackupJson(json: string): string {
  let changed = false;
  const parsed: unknown = JSON.parse(json, (key, value: unknown) => {
    if (key !== 'src' || typeof value !== 'string') return value;
    const resolved = resolveManagedMediaSource(value, 'backup');
    if (resolved !== value) changed = true;
    return resolved;
  });
  return changed ? JSON.stringify(parsed) : json;
}

function resolveDeep(value: unknown, policy: InboundMediaPolicy): unknown {
  if (Array.isArray(value)) {
    const mapped = value.map((entry) => resolveDeep(entry, policy));
    return mapped.some((item, index) => item !== value[index]) ? mapped : value;
  }
  if (!isPlainObject(value)) return value;

  let next = value;
  for (const [key, entry] of Object.entries(value)) {
    let resolved: unknown;
    if (key === 'src' && typeof entry === 'string') {
      resolved = resolveManagedMediaSource(entry, policy);
    } else if (policy === 'backup' && (key === 'background_json' || key === 'payload_json') && typeof entry === 'string') {
      resolved = resolveBackupJson(entry);
    } else {
      resolved = resolveDeep(entry, policy);
    }
    if (resolved === entry) continue;
    if (next === value) next = { ...value };
    next[key] = resolved;
  }
  return next;
}

/**
 * Check every src in edits, batches, nested groups, patches and snapshots.
 * Other strings (notes, titles, dialog paths) are never media capabilities.
 * updateMediaAssetSrc is the only mutation taking a positional src.
 */
export function resolveManagedMediaArgs(
  args: readonly unknown[],
  operation: keyof RpcOperations,
  pathGrants: PathGrantRegistry,
): unknown[] {
  const policy = operation === 'createMediaAsset' ? pathGrants : operation === 'restoreProjectBackup' ? 'backup' : 'managed';
  return args.map((arg, index) => {
    if (operation === 'updateMediaAssetSrc' && index === 1 && typeof arg === 'string') {
      return resolveManagedMediaSource(arg, pathGrants);
    }
    return resolveDeep(stripRendererThumbnailSrc(arg), policy);
  });
}
