// Deck-bundle manifest codecs (current and legacy versions).

import type { ItemType, ThemeOwnerType } from '@lumacast/composition';
import type { BundleItem, BundleItemV2, BundleManifest, BundleManifestV1, BundleManifestV2, BundleManifestV3, BundleMediaReference, BundleOverlay, BundlePlaylist, BundlePlaylistV1, BundlePlaylistV2, BundleSlide, BundleSlideV2, BundleStage, BundleTheme, BundleThemeV1, BundleThemeV2 } from './deck-bundle-manifest';
import { child, describe, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
import type { CodecContext } from './codec-core';
import { expectArray, expectBoolean, expectEnum, expectFiniteNumber, expectNullableString, expectString } from './codecs-primitives';
import { LYRIC_BLANK_SLIDE_MODES, THEME_OWNER_TYPES, decodeOverlayAnimation, decodeSlideBackground, decodeSlideElement } from './codecs-slides';
import { RPC_CUE_FAILURE_POLICIES, RPC_CUE_KINDS, RPC_ON_SCOPE_EXITS, RPC_SCOPE_LEVELS, RPC_TRIGGER_BINDING_TARGET_TYPES, decodeAutomationSteps, decodeCuePayload } from './codecs-automation';


// ---------------------------------------------------------------------------
// Deck bundle manifests (import/export boundary)
// ---------------------------------------------------------------------------

export const BUNDLE_FORMAT = 'cast-deck-bundle' as const;
export const BUNDLE_VERSION = 4 as const;
const BUNDLE_VERSION_3 = 3 as const;
const BUNDLE_PREVIOUS_VERSION = 2 as const;
const BUNDLE_LEGACY_VERSION = 1 as const;
const BUNDLE_LEGACY_THEME_KINDS = ['slides', 'lyrics', 'overlays'] as const;

export const ITEM_TYPES: readonly ItemType[] = ['presentation', 'lyric'];
const LEGACY_ITEM_TYPES = ['presentation', 'lyric', 'talk'] as const;
const LEGACY_THEME_OWNER_TYPES = ['presentation', 'lyric', 'talk', 'overlay'] as const;
const OVERLAY_TYPES = ['image', 'shape', 'text', 'video'] as const;
const BACKGROUND_SOURCES = ['theme', 'local'] as const;
const MEDIA_ELEMENT_TYPES = ['image', 'video'] as const;
const PLAYLIST_ROW_KINDS = ['item', 'separator'] as const;
const SLIDE_TRIGGER_TYPES = ['slide.take', 'slide.activate', 'slide.exit'] as const;
const MEDIA_ASSET_TYPES = ['image', 'video', 'audio'] as const;
const EXTERNAL_TARGET_KINDS = ['overlay', 'stage', 'automation'] as const;

function decodeMediaReferences(value: unknown, context: CodecContext): BundleMediaReference[] {
  const references = expectArray(value, context, 'mediaReferences');
  references.forEach((reference, index) => {
    if (!isRecord(reference)) fail(child(context, `mediaReferences[${index}]`), 'must be an object');
    expectString(reference.source, child(context, `mediaReferences[${index}]`), 'source');
    const elementTypes = expectArray(reference.elementTypes, child(context, `mediaReferences[${index}]`), 'elementTypes');
    elementTypes.forEach((elementType, typeIndex) => {
      expectEnum(elementType, child(context, `mediaReferences[${index}].elementTypes[${typeIndex}]`), '', MEDIA_ELEMENT_TYPES);
    });
    expectFiniteNumber(reference.occurrenceCount, child(context, `mediaReferences[${index}]`), 'occurrenceCount');
  });
  return references as BundleMediaReference[];
}

function decodeBundleBackground(value: Record<string, unknown>, context: CodecContext): void {
  if (value.background !== undefined && value.background !== null) {
    decodeSlideBackground(value.background, child(context, 'background'));
  }
}

function decodeBundleSlide(value: unknown, context: CodecContext): BundleSlide {
  if (!isRecord(value)) fail(context, 'slide must be an object');
  rejectUnknownKeys(value, context, ['id', 'width', 'height', 'notes', 'order', 'background', 'backgroundSource', 'elements']);
  expectString(value.id, context, 'id');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectString(value.notes, context, 'notes');
  expectFiniteNumber(value.order, context, 'order');
  decodeBundleBackground(value, context);
  if (value.backgroundSource !== undefined) {
    expectEnum(value.backgroundSource, context, 'backgroundSource', BACKGROUND_SOURCES);
  }
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleSlide>(value);
}

function decodeLegacyBundleSlide(value: unknown, context: CodecContext): BundleSlideV2 {
  if (!isRecord(value)) fail(context, 'slide must be an object');
  expectString(value.id, context, 'id');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectString(value.notes, context, 'notes');
  expectFiniteNumber(value.order, context, 'order');
  decodeBundleBackground(value, context);
  if (value.backgroundSource !== undefined) expectEnum(value.backgroundSource, context, 'backgroundSource', BACKGROUND_SOURCES);
  expectArray(value.elements, context, 'elements').forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  if (value.scriptBlocks !== undefined) {
    expectArray(value.scriptBlocks, context, 'scriptBlocks').forEach((block, index) => {
      const blockContext = child(context, `scriptBlocks[${index}]`);
      if (!isRecord(block)) fail(blockContext, 'must be an object');
      expectString(block.id, blockContext, 'id');
      expectString(block.text, blockContext, 'text');
      expectFiniteNumber(block.order, blockContext, 'order');
    });
  }
  return promoteValidated<BundleSlideV2>(value);
}

function decodeLegacyBundleItem(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'item must be an object');
  expectString(value.id, context, 'id');
  expectEnum(value.type, context, 'type', LEGACY_ITEM_TYPES);
  expectString(value.title, context, 'title');
  expectNullableString(value.themeId, context, 'themeId');
  expectFiniteNumber(value.order, context, 'order');
  expectArray(value.slides, context, 'slides').forEach((slide, index) => decodeLegacyBundleSlide(slide, child(context, `slides[${index}]`)));
}

function decodeBundleItem(value: unknown, context: CodecContext): BundleItem {
  if (!isRecord(value)) fail(context, 'item must be an object');
  rejectUnknownKeys(value, context, ['id', 'type', 'title', 'themeId', 'blankSlideMode', 'order', 'slides']);
  expectString(value.id, context, 'id');
  expectEnum(value.type, context, 'type', ITEM_TYPES);
  expectString(value.title, context, 'title');
  expectNullableString(value.themeId, context, 'themeId');
  if (value.blankSlideMode !== undefined) expectEnum(value.blankSlideMode, context, 'blankSlideMode', LYRIC_BLANK_SLIDE_MODES);
  if (value.type === 'presentation' && value.blankSlideMode !== undefined && value.blankSlideMode !== 'none') {
    fail(child(context, 'blankSlideMode'), 'is only supported for lyrics');
  }
  expectFiniteNumber(value.order, context, 'order');
  const slides = expectArray(value.slides, context, 'slides');
  slides.forEach((slide, index) => decodeBundleSlide(slide, child(context, `slides[${index}]`)));
  return promoteValidated<BundleItem>(value);
}

function decodeBundleTheme(value: unknown, context: CodecContext): BundleTheme {
  if (!isRecord(value)) fail(context, 'theme must be an object');
  rejectUnknownKeys(value, context, ['id', 'name', 'themeType', 'width', 'height', 'order', 'background', 'elements']);
  decodeBundleBackground(value, context);
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectEnum(value.themeType, context, 'themeType', THEME_OWNER_TYPES);
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.order, context, 'order');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleTheme>(value);
}

function decodeBundleOverlay(value: unknown, context: CodecContext): BundleOverlay {
  if (!isRecord(value)) fail(context, 'overlay must be an object');
  decodeBundleBackground(value, context);
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectEnum(value.type, context, 'type', OVERLAY_TYPES);
  expectFiniteNumber(value.x, context, 'x');
  expectFiniteNumber(value.y, context, 'y');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.opacity, context, 'opacity');
  expectFiniteNumber(value.zIndex, context, 'zIndex');
  expectBoolean(value.enabled, context, 'enabled');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  decodeOverlayAnimation(value.animation, child(context, 'animation'));
  return promoteValidated<BundleOverlay>(value);
}

function decodeBundleStage(value: unknown, context: CodecContext): BundleStage {
  if (!isRecord(value)) fail(context, 'stage must be an object');
  decodeBundleBackground(value, context);
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.order, context, 'order');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleStage>(value);
}

/**
 * Decodes one flat playlist row, discriminated on `kind`. An `'item'` row's
 * owner-exclusivity rule is applied by the single interpretation point
 * (@core/deck-bundles' `getBundlePlaylistEntryReference`), not
 * re-derived here; a `'separator'` row owns no item and carries a label and
 * color instead.
 */
function decodeBundlePlaylistRow(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'row must be an object');
  expectString(value.id, context, 'id');
  const kind = expectEnum(value.kind, context, 'kind', PLAYLIST_ROW_KINDS);
  expectFiniteNumber(value.order, context, 'order');
  if (kind === 'item') {
    rejectUnknownKeys(value, context, ['id', 'kind', 'presentationId', 'lyricId', 'order']);
    expectNullableString(value.presentationId, context, 'presentationId');
    expectNullableString(value.lyricId, context, 'lyricId');
  } else {
    rejectUnknownKeys(value, context, ['id', 'kind', 'label', 'colorKey', 'order']);
    expectString(value.label, context, 'label');
    expectNullableString(value.colorKey, context, 'colorKey');
  }
}

function decodeLegacyBundlePlaylistV2(value: unknown, context: CodecContext): BundlePlaylistV2 {
  if (!isRecord(value)) fail(context, 'playlist must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectFiniteNumber(value.order, context, 'order');
  expectArray(value.rows, context, 'rows').forEach((row, rowIndex) => {
    const rowContext = child(context, `rows[${rowIndex}]`);
    if (!isRecord(row)) fail(rowContext, 'row must be an object');
    expectString(row.id, rowContext, 'id');
    const kind = expectEnum(row.kind, rowContext, 'kind', PLAYLIST_ROW_KINDS);
    expectFiniteNumber(row.order, rowContext, 'order');
    if (kind === 'item') {
      expectNullableString(row.presentationId, rowContext, 'presentationId');
      expectNullableString(row.lyricId, rowContext, 'lyricId');
      expectNullableString(row.talkId, rowContext, 'talkId');
    } else {
      expectString(row.label, rowContext, 'label');
      expectNullableString(row.colorKey, rowContext, 'colorKey');
    }
  });
  return promoteValidated<BundlePlaylistV2>(value);
}

function decodeBundlePlaylist(value: unknown, context: CodecContext): BundlePlaylist {
  if (!isRecord(value)) fail(context, 'playlist must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  if (value.icon !== undefined) expectNullableString(value.icon, context, 'icon');
  expectFiniteNumber(value.order, context, 'order');
  const rows = expectArray(value.rows, context, 'rows');
  rows.forEach((row, rowIndex) => decodeBundlePlaylistRow(row, child(context, `rows[${rowIndex}]`)));
  return promoteValidated<BundlePlaylist>(value);
}

// ---------------------------------------------------------------------------
// Legacy (v1) bundle manifest decode + normalization (#219 item-model
// refactor, wave K). `decodeBundleManifest`'s legacy branch below decodes an
// untrusted v1 document with the functions in this section, then converts it
// to the current v3 shape with `normalizeBundleManifestV1` before returning
// — every other decoder in this module (and every caller of
// `decodeBundleManifest`) only ever sees v3 data.
// ---------------------------------------------------------------------------

function decodeLegacyBundleTheme(value: unknown, context: CodecContext): BundleThemeV1 {
  if (!isRecord(value)) fail(context, 'theme must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectEnum(value.kind, context, 'kind', BUNDLE_LEGACY_THEME_KINDS);
  expectFiniteNumber(value.width, context, 'width');
  expectFiniteNumber(value.height, context, 'height');
  expectFiniteNumber(value.order, context, 'order');
  const elements = expectArray(value.elements, context, 'elements');
  elements.forEach((element, index) => decodeSlideElement(element, child(context, `elements[${index}]`)));
  return promoteValidated<BundleThemeV1>(value);
}

function decodeLegacyBundlePlaylist(value: unknown, context: CodecContext): BundlePlaylistV1 {
  if (!isRecord(value)) fail(context, 'playlist must be an object');
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectString(value.libraryName, context, 'libraryName');
  expectFiniteNumber(value.order, context, 'order');
  const groups = expectArray(value.groups, context, 'groups');
  groups.forEach((group, groupIndex) => {
    const groupContext = child(context, `groups[${groupIndex}]`);
    if (!isRecord(group)) fail(groupContext, 'must be an object');
    expectString(group.id, groupContext, 'id');
    expectString(group.name, groupContext, 'name');
    expectNullableString(group.colorKey, groupContext, 'colorKey');
    expectFiniteNumber(group.order, groupContext, 'order');
    const entries = expectArray(group.entries, groupContext, 'entries');
    entries.forEach((entry, entryIndex) => {
      const entryContext = child(groupContext, `entries[${entryIndex}]`);
      if (!isRecord(entry)) fail(entryContext, 'must be an object');
      expectString(entry.id, entryContext, 'id');
      // talkId is optional in the v1 wire shape: omitted stays omitted, null
      // stays null; owner-exclusivity is a domain rule applied downstream
      // (@lumacast/protocol's `getBundlePlaylistEntryReference`), not
      // re-derived here.
      expectNullableString(entry.presentationId, entryContext, 'presentationId');
      expectNullableString(entry.lyricId, entryContext, 'lyricId');
      if (entry.talkId !== undefined) expectNullableString(entry.talkId, entryContext, 'talkId');
      expectFiniteNumber(entry.order, entryContext, 'order');
    });
  });
  return promoteValidated<BundlePlaylistV1>(value);
}

/**
 * Decodes an untrusted v1 (pre-#219) deck-bundle manifest — the
 * nested-group, `kind`-tagged-theme, `libraryName`-carrying shape. Reuses
 * The legacy item decoder accepts Talk items solely so normalization can
 * discard them before returning the current manifest.
 */
function decodeLegacyBundleManifest(value: Record<string, unknown>, context: CodecContext): BundleManifestV1 {
  expectString(value.exportedAt, context, 'exportedAt');

  const items = expectArray(value.items, context, 'items');
  items.forEach((item, index) => decodeLegacyBundleItem(item, child(context, `items[${index}]`)));

  const themes = expectArray(value.themes, context, 'themes');
  themes.forEach((theme, index) => decodeLegacyBundleTheme(theme, child(context, `themes[${index}]`)));

  decodeMediaReferences(value.mediaReferences, context);

  if (value.overlays !== undefined) {
    const overlays = expectArray(value.overlays, context, 'overlays');
    overlays.forEach((overlay, index) => decodeBundleOverlay(overlay, child(context, `overlays[${index}]`)));
  }

  if (value.stages !== undefined) {
    const stages = expectArray(value.stages, context, 'stages');
    stages.forEach((stage, index) => decodeBundleStage(stage, child(context, `stages[${index}]`)));
  }

  if (value.playlists !== undefined) {
    const playlists = expectArray(value.playlists, context, 'playlists');
    playlists.forEach((playlist, index) => decodeLegacyBundlePlaylist(playlist, child(context, `playlists[${index}]`)));
  }

  return promoteValidated<BundleManifestV1>(value);
}

/**
 * Converts a structurally-decoded v1 (pre-#219) bundle manifest into the
 * current v3 shape (decision D8). Pure and total: never throws on a document
 * that already passed `decodeLegacyBundleManifest`.
 *
 * - Talk items are discarded; retained item slides lose legacy script blocks.
 *   Overlays and stages are carried through verbatim.
 * - themes: `kind: 'lyrics'` → `themeType: 'lyric'`; `kind: 'overlays'` →
 *   `themeType: 'overlay'`; `kind: 'slides'` → `themeType: 'presentation'`
 *   (the copy lands in the presentation family). A slides theme referenced
 *   only by discarded Talk items is discarded too.
 * - playlists are dropped: they stay on the computer that made the file.
 * - `mediaReferences` is carried through as decoded: every real consumer
 *   (`inspectImportBundle`, `finalizeImportBundle`) recomputes it itself via
 *   `collectBundleMediaReferences` before using it, so a decode-time value
 *   only needs to be structurally valid, not perfectly accurate against the
 *   post-clone element set.
 */
export function normalizeBundleManifestV1(legacy: BundleManifestV1): BundleManifest {
  const retainedItems = legacy.items.filter(
    (item): item is BundleItemV2 & { type: ItemType } => item.type !== 'talk',
  );
  const retainedSlideThemeIds = new Set(retainedItems.flatMap((item) => item.themeId ? [item.themeId] : []));
  const themes: BundleTheme[] = legacy.themes
    .filter((theme) => theme.kind !== 'slides' || retainedSlideThemeIds.has(theme.id) || !legacy.items.some((item) => item.themeId === theme.id))
    .map((theme) => ({
      id: theme.id,
      name: theme.name,
      themeType: theme.kind === 'lyrics' ? 'lyric' : theme.kind === 'overlays' ? 'overlay' : 'presentation',
      width: theme.width,
      height: theme.height,
      order: theme.order,
      elements: theme.elements,
    }));
  const items: BundleItem[] = retainedItems.map((item) => ({
    ...item,
    slides: item.slides.map(({ scriptBlocks: _discarded, ...slide }) => slide),
  }));

  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: legacy.exportedAt,
    items,
    themes,
    mediaReferences: legacy.mediaReferences,
    ...(legacy.overlays !== undefined ? { overlays: legacy.overlays } : {}),
    ...(legacy.stages !== undefined ? { stages: legacy.stages } : {}),
  };
}

export function normalizeBundleManifestV2(legacy: BundleManifestV2): BundleManifest {
  const retainedItems = legacy.items.filter(
    (item): item is BundleItemV2 & { type: ItemType } => item.type !== 'talk',
  );
  const retainedThemeIds = new Set(legacy.themes.filter((theme) => theme.themeType !== 'talk').map((theme) => theme.id));
  const items: BundleItem[] = retainedItems.map((item) => ({
    ...item,
    themeId: item.themeId && retainedThemeIds.has(item.themeId) ? item.themeId : null,
    slides: item.slides.map(({ scriptBlocks: _discarded, ...slide }) => slide),
  }));
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: legacy.exportedAt,
    items,
    themes: legacy.themes.filter((theme): theme is BundleThemeV2 & { themeType: ThemeOwnerType } => theme.themeType !== 'talk'),
    mediaReferences: legacy.mediaReferences,
    ...(legacy.overlays !== undefined ? { overlays: legacy.overlays } : {}),
    ...(legacy.stages !== undefined ? { stages: legacy.stages } : {}),
  };
}

/** Version 3 matches version 4 apart from its playlists, which are dropped. */
export function normalizeBundleManifestV3(legacy: BundleManifestV3): BundleManifest {
  const { playlists: _dropped, version: _version, ...rest } = legacy;
  return { ...rest, version: BUNDLE_VERSION };
}

function decodeLegacyBundleManifestV2(value: Record<string, unknown>, context: CodecContext): BundleManifestV2 {
  expectString(value.exportedAt, context, 'exportedAt');
  expectArray(value.items, context, 'items').forEach((item, index) => decodeLegacyBundleItem(item, child(context, `items[${index}]`)));
  expectArray(value.themes, context, 'themes').forEach((theme, index) => {
    const themeContext = child(context, `themes[${index}]`);
    if (!isRecord(theme)) fail(themeContext, 'theme must be an object');
    decodeBundleBackground(theme, themeContext);
    expectString(theme.id, themeContext, 'id');
    expectString(theme.name, themeContext, 'name');
    expectEnum(theme.themeType, themeContext, 'themeType', LEGACY_THEME_OWNER_TYPES);
    expectFiniteNumber(theme.width, themeContext, 'width');
    expectFiniteNumber(theme.height, themeContext, 'height');
    expectFiniteNumber(theme.order, themeContext, 'order');
    expectArray(theme.elements, themeContext, 'elements').forEach((element, elementIndex) => decodeSlideElement(element, child(themeContext, `elements[${elementIndex}]`)));
  });
  decodeMediaReferences(value.mediaReferences, context);
  if (value.overlays !== undefined) expectArray(value.overlays, context, 'overlays').forEach((overlay, index) => decodeBundleOverlay(overlay, child(context, `overlays[${index}]`)));
  if (value.stages !== undefined) expectArray(value.stages, context, 'stages').forEach((stage, index) => decodeBundleStage(stage, child(context, `stages[${index}]`)));
  if (value.playlists !== undefined) expectArray(value.playlists, context, 'playlists').forEach((playlist, index) => decodeLegacyBundlePlaylistV2(playlist, child(context, `playlists[${index}]`)));
  return promoteValidated<BundleManifestV2>(value);
}

/**
 * Decodes an untrusted deck-bundle manifest. Rejects unknown formats
 * explicitly. Version 1 (the pre-#219 nested-group shape) is decoded via
 * `decodeLegacyBundleManifest` and converted to the current v3 shape via
 * `normalizeBundleManifestV1` — a v1 document that fails that structural
 * decode is still rejected explicitly, never silently misparsed against the
 * current shape below. Rejects future versions explicitly, then validates the
 * full structural shape of items, themes, overlays, stages, playlists, and
 * every nested slide element, background, and animation.
 */
export function decodeBundleManifest(value: unknown, context: CodecContext): BundleManifest {
  if (!isRecord(value)) fail(context, 'manifest must be an object');

  if (value.format !== BUNDLE_FORMAT) {
    if (typeof value.format === 'string') {
      fail(context, `unsupported bundle format ${JSON.stringify(value.format)}`);
    }
    fail(context, 'bundle format must be a string');
  }
  if (value.version === BUNDLE_LEGACY_VERSION) {
    const legacy = decodeLegacyBundleManifest(value, context);
    return normalizeBundleManifestV1(legacy);
  }
  if (value.version === BUNDLE_PREVIOUS_VERSION) {
    return normalizeBundleManifestV2(decodeLegacyBundleManifestV2(value, context));
  }
  if (value.version === BUNDLE_VERSION_3) {
    rejectUnknownKeys(value, context, [
      'format', 'version', 'exportedAt', 'items', 'themes', 'mediaReferences',
      'overlays', 'stages', 'playlists',
    ]);
    decodeBundleContent(value, context);
    if (value.playlists !== undefined) {
      const playlists = expectArray(value.playlists, context, 'playlists');
      playlists.forEach((playlist, index) => decodeBundlePlaylist(playlist, child(context, `playlists[${index}]`)));
    }
    return normalizeBundleManifestV3(promoteValidated<BundleManifestV3>(value));
  }
  if (value.version !== BUNDLE_VERSION) {
    if (typeof value.version === 'number' && value.version > BUNDLE_VERSION) {
      fail(context, `future bundle version ${value.version} is not supported; this build supports version ${BUNDLE_VERSION}`);
    }
    fail(context, `unsupported bundle version ${describe(value.version)}; this build supports version ${BUNDLE_VERSION}`);
  }

  rejectUnknownKeys(value, context, [
    'format', 'version', 'exportedAt', 'items', 'themes', 'mediaReferences',
    'overlays', 'stages', 'cues', 'automations', 'triggers', 'mediaAssets', 'mediaFiles', 'externalTargets',
  ]);
  decodeBundleContent(value, context);
  decodeOptionalList(value, context, 'cues', decodeBundleCue);
  decodeOptionalList(value, context, 'automations', decodeBundleAutomation);
  decodeOptionalList(value, context, 'triggers', decodeBundleTrigger);
  decodeOptionalList(value, context, 'mediaAssets', decodeBundleMediaAsset);
  decodeOptionalList(value, context, 'mediaFiles', decodeBundleMediaFile);
  decodeOptionalList(value, context, 'externalTargets', decodeBundleExternalTarget);
  return promoteValidated<BundleManifest>(value);
}

function decodeOptionalList(value: Record<string, unknown>, context: CodecContext, field: string, decode: (entry: unknown, context: CodecContext) => void): void {
  if (value[field] === undefined) return;
  expectArray(value[field], context, field).forEach((entry, index) => decode(entry, child(context, `${field}[${index}]`)));
}

function decodeBundleCue(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'cue must be an object');
  rejectUnknownKeys(value, context, ['id', 'kind', 'payload', 'failurePolicy']);
  expectString(value.id, context, 'id');
  expectEnum(value.kind, context, 'kind', RPC_CUE_KINDS);
  decodeCuePayload(value.payload, child(context, 'payload'));
  expectEnum(value.failurePolicy, context, 'failurePolicy', RPC_CUE_FAILURE_POLICIES);
}

function decodeBundleAutomation(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'automation must be an object');
  rejectUnknownKeys(value, context, ['id', 'name', 'description', 'order', 'scopeLevel', 'onScopeExit', 'loopEnabled', 'loopCount', 'steps']);
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
  expectString(value.description, context, 'description');
  expectFiniteNumber(value.order, context, 'order');
  expectEnum(value.scopeLevel, context, 'scopeLevel', RPC_SCOPE_LEVELS);
  expectEnum(value.onScopeExit, context, 'onScopeExit', RPC_ON_SCOPE_EXITS);
  expectBoolean(value.loopEnabled, context, 'loopEnabled');
  if (value.loopCount !== null) expectFiniteNumber(value.loopCount, context, 'loopCount');
  decodeAutomationSteps(value.steps, child(context, 'steps'));
}

function decodeBundleTrigger(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'trigger must be an object');
  rejectUnknownKeys(value, context, ['id', 'triggerType', 'sourceId', 'targetType', 'targetId', 'config', 'enabled']);
  expectString(value.id, context, 'id');
  expectEnum(value.triggerType, context, 'triggerType', SLIDE_TRIGGER_TYPES);
  expectString(value.sourceId, context, 'sourceId');
  expectEnum(value.targetType, context, 'targetType', RPC_TRIGGER_BINDING_TARGET_TYPES);
  expectString(value.targetId, context, 'targetId');
  if (!isRecord(value.config)) fail(child(context, 'config'), 'must be an object');
  expectBoolean(value.enabled, context, 'enabled');
}

function expectNullableFiniteNumber(value: unknown, context: CodecContext, field: string): void {
  if (value !== null) expectFiniteNumber(value, context, field);
}

function decodeBundleMediaAsset(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'media asset must be an object');
  rejectUnknownKeys(value, context, ['id', 'type', 'name', 'src', 'width', 'height', 'duration']);
  expectString(value.id, context, 'id');
  expectEnum(value.type, context, 'type', MEDIA_ASSET_TYPES);
  expectString(value.name, context, 'name');
  expectString(value.src, context, 'src');
  expectNullableFiniteNumber(value.width, context, 'width');
  expectNullableFiniteNumber(value.height, context, 'height');
  expectNullableFiniteNumber(value.duration, context, 'duration');
}

function decodeBundleMediaFile(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'media file must be an object');
  rejectUnknownKeys(value, context, ['source', 'entry', 'size']);
  expectString(value.source, context, 'source');
  const entry = expectString(value.entry, context, 'entry');
  if (!/^media\/[^/\\]+$/.test(entry) || entry === 'media/.' || entry === 'media/..') fail(child(context, 'entry'), 'must name a file under media/');
  const size = expectFiniteNumber(value.size, context, 'size');
  if (size < 0) fail(child(context, 'size'), 'must not be negative');
}

function decodeBundleExternalTarget(value: unknown, context: CodecContext): void {
  if (!isRecord(value)) fail(context, 'target must be an object');
  rejectUnknownKeys(value, context, ['kind', 'id', 'name']);
  expectEnum(value.kind, context, 'kind', EXTERNAL_TARGET_KINDS);
  expectString(value.id, context, 'id');
  expectString(value.name, context, 'name');
}

/** The sections versions 3 and 4 share. */
function decodeBundleContent(value: Record<string, unknown>, context: CodecContext): void {
  expectString(value.exportedAt, context, 'exportedAt');

  const items = expectArray(value.items, context, 'items');
  items.forEach((item, index) => decodeBundleItem(item, child(context, `items[${index}]`)));

  const themes = expectArray(value.themes, context, 'themes');
  themes.forEach((theme, index) => decodeBundleTheme(theme, child(context, `themes[${index}]`)));

  decodeMediaReferences(value.mediaReferences, context);

  if (value.overlays !== undefined) {
    const overlays = expectArray(value.overlays, context, 'overlays');
    overlays.forEach((overlay, index) => decodeBundleOverlay(overlay, child(context, `overlays[${index}]`)));
  }

  if (value.stages !== undefined) {
    const stages = expectArray(value.stages, context, 'stages');
    stages.forEach((stage, index) => decodeBundleStage(stage, child(context, `stages[${index}]`)));
  }

}
