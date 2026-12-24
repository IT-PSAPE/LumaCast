import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SNAPSHOT_TABLE_KEYS, cloneBundleManifest, collectBundleMediaReferences, visitBundleMedia, validateBundleManifest, decodeSlideBackgroundJson } from '@lumacast/protocol';
import type { AppSnapshot, BundleAutomation, BundleConnectionKind, BundleContentKind, BundleCue, BundleExportEstimate, BundleExportSelection, BundleExternalTarget, BundleImportConflict, BundleImportConnection, BundleImportInput, BundleImportResult, BundleInspection, BundleItem, BundleManifest, BundleMediaAsset, BundleOverlay, BundlePendingConnection, BundleSlide, BundleStage, BundleTheme, BundleTrigger, SnapshotPatch } from '@lumacast/protocol';
import { asTypedSlideElement, resolveLinkedSlideElements, stampExplicitOverrides } from '@lumacast/composition';
import type { ItemType, ThemeOwnerType, Lyric, SlideBackground, SlideBackgroundSource, SlideElement, SlideElementPayload, MediaAsset, MediaAssetType, Overlay, PresentationTheme, Stage } from '@lumacast/composition';
import { SLIDE_TRIGGER_TYPES, cueIdsInSteps, mapSteps } from '@lumacast/automation';
import type { AutomationStep, Cue, CuePayload } from '@lumacast/automation';
import { createId, nowIso } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import { SqliteDatabase } from '../sqlite';
import { isBrokenMediaSource } from '../media-source-utils';
import { defineMethods } from './define';
import { DEFAULT_W, DEFAULT_H, THEME_TABLE_BY_TYPE, ITEM_TABLE_BY_TYPE, ITEM_OWNER_COLUMN_BY_TYPE, themeContainerKind, persistedContext, INSERT_SLIDE_ELEMENT_SQL, slideElementParams, normalizeOverlayAnimation } from './support';

/** Named SQL statements for this module. */
const SQL = {
  insertPresentationThemes: `INSERT INTO presentation_themes (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertLyricThemes: `INSERT INTO lyric_themes (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertOverlayThemes: `INSERT INTO overlay_themes (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  insertPresentations: `INSERT INTO presentations (id, title, theme_id, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  insertLyrics: `INSERT INTO lyrics (id, title, theme_id, blank_slide_mode, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  updatePresentation: `UPDATE presentations SET title = ?, theme_id = ?, updated_at = ? WHERE id = ?`,
  updateLyric: `UPDATE lyrics SET title = ?, theme_id = ?, blank_slide_mode = ?, updated_at = ? WHERE id = ?`,
  insertSlides: `INSERT INTO slides (id, presentation_id, lyric_id, kind, width, height, notes, background_json, background_source, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertImageAssets: `INSERT INTO image_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertVideoAssets: `INSERT INTO video_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertAudioAssets: `INSERT INTO audio_assets (id, name, src, width, height, duration, codec, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertOverlays: `INSERT INTO overlays (id, name, enabled, animation_json, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  updateOverlay: `UPDATE overlays SET name = ?, enabled = ?, animation_json = ?, updated_at = ? WHERE id = ?`,
  insertStages: `INSERT INTO stages (id, name, width, height, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  updateStage: `UPDATE stages SET name = ?, width = ?, height = ?, updated_at = ? WHERE id = ?`,
  insertCues: `INSERT INTO cues (id, kind, payload_json, failure_policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  deleteCue: `DELETE FROM cues WHERE id = ?`,
  insertAutomations: `INSERT INTO automations
    (id, name, description, scope_level, on_scope_exit, loop_enabled, loop_count, steps_json, order_index, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  updateAutomation: `UPDATE automations
    SET name = ?, description = ?, scope_level = ?, on_scope_exit = ?, loop_enabled = ?, loop_count = ?, steps_json = ?, updated_at = ?
    WHERE id = ?`,
  selectAutomationSteps: `SELECT id, steps_json FROM automations`,
  selectCueTriggerTargets: `SELECT target_id FROM trigger_bindings WHERE target_type = 'cue'`,
  insertTriggerBindings: `INSERT INTO trigger_bindings
    (id, trigger_type, source_id, target_type, target_id, config_json, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  selectStages: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM stages`,
  selectPresentations: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM presentations`,
  selectLyrics: `SELECT COALESCE(MAX(order_index), -1) + 1 AS next_order FROM lyrics`,
} as const;

function toBundleTheme(theme: PresentationTheme, themeType: ThemeOwnerType): BundleTheme {
  return {
    id: theme.id,
    name: theme.name,
    themeType,
    width: theme.width,
    height: theme.height,
    order: theme.order,
    ...(theme.background ? { background: theme.background } : {}),
    elements: theme.elements,
  };
}

function toBundleOverlay(overlay: Overlay): BundleOverlay {
  // Bundle format keeps a flat summary so older importers still work; derive
  // it from the highest-z_index element each time we export.
  const summary = summarizeOverlayElements(overlay.elements);
  return {
    id: overlay.id,
    name: overlay.name,
    type: summary.type,
    x: summary.x,
    y: summary.y,
    width: summary.width,
    height: summary.height,
    opacity: summary.opacity,
    zIndex: summary.zIndex,
    enabled: overlay.enabled,
    ...(overlay.background ? { background: overlay.background } : {}),
    elements: overlay.elements,
    animation: overlay.animation,
  };
}

function toBundleStage(stage: Stage): BundleStage {
  return {
    id: stage.id,
    name: stage.name,
    width: stage.width,
    height: stage.height,
    order: stage.order,
    ...(stage.background ? { background: stage.background } : {}),
    elements: stage.elements,
  };
}

function emptyOverlayPayload(): SlideElementPayload {
  return {
    text: '',
    fontFamily: 'Avenir Next',
    fontSize: 48,
    color: '#FFFFFF',
    alignment: 'left',
    weight: '700',
  };
}

// Used only when serializing to BundleOverlay (legacy export shape that
// kept a flat summary alongside the full elements list).
interface OverlaySummary {
  type: 'text' | 'image' | 'video' | 'shape';
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  zIndex: number;
  payload: SlideElementPayload;
}

function summarizeOverlayElements(elements: SlideElement[]): OverlaySummary {
  const primary = elements
    .slice()
    .sort((a, b) => a.zIndex - b.zIndex)
    .at(-1);

  if (!primary) {
    return {
      type: 'text',
      x: 0,
      y: 0,
      width: DEFAULT_W,
      height: DEFAULT_H,
      opacity: 1,
      zIndex: 0,
      payload: emptyOverlayPayload(),
    };
  }

  return {
    type: primary.type === 'shape' ? 'shape' : primary.type === 'text' ? 'text' : primary.type === 'video' ? 'video' : 'image',
    x: primary.x,
    y: primary.y,
    width: primary.width,
    height: primary.height,
    opacity: primary.opacity,
    zIndex: primary.zIndex,
    payload: primary.payload,
  };
}

// Theme edits can leave deleted or type-changed rows in storage. Resolve on
// both sides of the archive boundary, before scanning media or remapping ids,
// so hidden rows in earlier exports cannot become local content on import.
function resolveBundleSlides(item: BundleItem, theme: BundleTheme, exportedAt: string, mode: 'export' | 'import'): void {
  const source = { elements: theme.elements, updatedAt: exportedAt };
  for (const slide of item.slides) {
    // Preserve deliberate local differences from pre-override bundles.
    const elements = mode === 'import'
      ? slide.elements.map((element) => element.themeOverrideKeys === undefined
        ? stampExplicitOverrides(source, [element])[0]
        : element)
      : slide.elements;
    slide.elements = resolveLinkedSlideElements(source, slide.id, elements);
    if (slide.backgroundSource !== 'theme') continue;
    if (mode === 'import' && theme.background === undefined && slide.background) {
      // Older exports omitted the theme background. Keep the surviving copy.
      slide.backgroundSource = 'local';
    } else {
      slide.background = theme.background ?? null;
    }
  }
}

interface ImportedMediaAssets {
  bySource: Map<string, Id>;
  byId: Map<Id, Pick<MediaAsset, 'type' | 'src'>>;
}

// A bundle carries sources and optional links. Preserve a link when it still
// names the same local asset, otherwise resolve by source.
function importMediaLink<T extends { src: string }>(
  media: T & { mediaAssetId?: Id | null }, type: 'image' | 'video', assets: ImportedMediaAssets,
) {
  const linked = media.mediaAssetId ? assets.byId.get(media.mediaAssetId) : undefined;
  const mediaAssetId = linked?.type === type && linked.src === media.src
    ? media.mediaAssetId
    : assets.bySource.get(`${type}:${media.src}`) ?? null;
  return { ...media, mediaAssetId };
}

// Children are stored inline, but have their own ids and theme links just
// like top-level rows. Keep the mapping scoped to the item's imported theme.
function importElement(
  element: SlideElement,
  slideId: Id,
  id: Id,
  now: string,
  assets: ImportedMediaAssets,
  themeIds?: { record: Map<Id, Id> } | { resolve: ReadonlyMap<Id, Id> },
): SlideElement {
  if (themeIds && 'record' in themeIds) themeIds.record.set(element.id, id);
  const sourceThemeElementId = themeIds && 'resolve' in themeIds && element.sourceThemeElementId
    ? themeIds.resolve.get(element.sourceThemeElementId) ?? null
    : null;
  const typed = asTypedSlideElement(element);
  let payload = typed.payload;
  if (typed.type === 'group') {
    payload = {
      ...typed.payload,
      children: typed.payload.children.map((child, index) =>
        importElement(child, slideId, `${id}:child:${index}`, now, assets, themeIds)),
    };
  } else if ((typed.type === 'image' || typed.type === 'video') && 'mediaAssetId' in typed.payload) {
    payload = importMediaLink(typed.payload, typed.type, assets);
  }
  return {
    ...element, id, slideId, payload, sourceThemeElementId,
    themeOverrideKeys: sourceThemeElementId ? element.themeOverrideKeys : null,
    createdAt: now,
    updatedAt: now,
  };
}

/** Library rows that elements and backgrounds link to, including inside groups. */
function collectLinkedMediaAssetIds(manifest: Pick<BundleManifest, 'items' | 'themes' | 'overlays' | 'stages'>): Set<Id> {
  const ids = new Set<Id>();
  const walk = (elements: readonly SlideElement[]) => {
    for (const element of elements) {
      const typed = asTypedSlideElement(element);
      if (typed.type === 'group') walk(typed.payload.children);
      else if ((typed.type === 'image' || typed.type === 'video') && 'mediaAssetId' in typed.payload && typed.payload.mediaAssetId) ids.add(typed.payload.mediaAssetId);
    }
  };
  const visit = (slide: { background?: SlideBackground | null; elements: SlideElement[] }) => {
    const background = slide.background;
    if ((background?.type === 'image' || background?.type === 'video') && background.mediaAssetId) ids.add(background.mediaAssetId);
    walk(slide.elements);
  };
  for (const item of manifest.items) item.slides.forEach(visit);
  manifest.themes.forEach(visit);
  (manifest.overlays ?? []).forEach(visit);
  (manifest.stages ?? []).forEach(visit);
  return ids;
}

/** The id a cue points at, by the kind of thing it is. `flow.lifecycle` on every run (`*`) points at nothing. */
function cueTarget(cue: Pick<Cue, 'kind' | 'payload'>): { kind: BundleConnectionKind | 'asset'; id: Id } | null {
  const payload = cue.payload as Record<string, unknown>;
  if (typeof payload.overlayId === 'string') return { kind: 'overlay', id: payload.overlayId };
  if (typeof payload.stageId === 'string') return { kind: 'stage', id: payload.stageId };
  if (typeof payload.assetId === 'string') return { kind: 'asset', id: payload.assetId };
  if (cue.kind === 'flow.lifecycle' && typeof payload.target === 'string' && payload.target !== '*') return { kind: 'automation', id: payload.target };
  return null;
}

function retargetCue(payload: CuePayload, id: Id): CuePayload {
  const record = payload as Record<string, unknown>;
  if ('overlayId' in record) return { overlayId: id };
  if ('stageId' in record) return { stageId: id };
  if ('assetId' in record) return { assetId: id };
  if ('action' in record) return { ...(payload as { action: 'cancel' | 'revert' }), target: id };
  return payload;
}

/** An import touches too many tables, some of them indirectly, to list its rows as it goes. */
function diffSnapshots(before: AppSnapshot, after: AppSnapshot, version: number): SnapshotPatch {
  const upserts: Record<string, unknown[]> = {};
  const deletes: SnapshotPatch['deletes'] = {};
  for (const key of SNAPSHOT_TABLE_KEYS) {
    const previous = new Map((before[key] ?? []).map((row) => [row.id, row] as const));
    const changed: unknown[] = [];
    for (const row of after[key] ?? []) {
      if (!isDeepStrictEqual(previous.get(row.id), row)) changed.push(row);
      previous.delete(row.id);
    }
    if (changed.length > 0) upserts[key] = changed;
    if (previous.size > 0) deletes[key] = [...previous.keys()];
  }
  return { version, upserts, deletes };
}

const sameName = (left: string, right: string) => left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
const CONFLICT_ORDER: BundleContentKind[] = ['presentation', 'lyric', 'theme', 'overlay', 'stage', 'automation'];
const conflictKey = (kind: BundleContentKind, id: Id) => `${kind}:${id}`;
const mediaKey = (source: string) => `media:${source}`;
const fileName = (source: string) => {
  const base = path.basename(decodeURIComponent(source.replace(/[?#].*$/, '')));
  return base || source;
};

/** What import would do before any choice is made: what already exists, and what needs connecting. */
interface BundleImportPlan {
  conflicts: BundleImportConflict[];
  /** By conflict key: the local row with the same name and kind. */
  localIds: Map<string, Id>;
  connections: Array<BundleImportConnection & { targetId?: Id; source?: string }>;
  /** External cue targets found here by name, by `kind:fileId`. */
  matchedTargets: Map<string, Id>;
}

export interface BundlesApi {
  exportBundle(selection: BundleExportSelection): BundleManifest;
  estimateBundleExport(selection: BundleExportSelection): BundleExportEstimate & { sources: string[] };
  inspectImportBundle(manifest: BundleManifest): BundleInspection;
  finalizeImportBundle(manifest: BundleManifest, input: BundleImportInput): BundleImportResult;
}

export interface BundlesInternals {
  getBundleItemById(itemId: Id): BundleItem | null;
  getBundleThemeById(themeId: Id, themeType: ThemeOwnerType): BundleTheme | null;
  findBundleThemeType(themeId: Id): ThemeOwnerType | null;
  prepareImportBundle(manifest: BundleManifest, operation: string): BundleManifest;
  planBundleImport(manifest: BundleManifest): BundleImportPlan;
  inferImportedMediaAssetType(
      elementTypes: Array<'image' | 'video'>,
      src: string,
    ): MediaAsset['type'];
}

export const bundlesApi = defineMethods<BundlesApi>({
  exportBundle(selection: BundleExportSelection): BundleManifest {
    const items = Array.from(new Set(selection.itemIds))
      .map((itemId) => this.getBundleItemById(itemId))
      .filter((item): item is BundleItem => item !== null)
      .sort((left, right) => left.order - right.order || left.title.localeCompare(right.title));

    // Every exported item takes its theme. Picked themes go too.
    const themeRefs = new Map<Id, ThemeOwnerType>();
    for (const item of items) {
      if (item.themeId) themeRefs.set(item.themeId, item.type);
    }
    for (const themeId of selection.themeIds ?? []) {
      const themeType = this.findBundleThemeType(themeId);
      if (themeType) themeRefs.set(themeId, themeType);
    }
    const themes = Array.from(themeRefs.entries())
      .map(([themeId, themeType]) => this.getBundleThemeById(themeId, themeType))
      .filter((theme): theme is BundleTheme => theme !== null)
      .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));

    const exportedAt = nowIso();
    const themesById = new Map(themes.map((theme) => [theme.id, theme]));
    for (const item of items) {
      const theme = item.themeId ? themesById.get(item.themeId) : undefined;
      if (theme) resolveBundleSlides(item, theme, exportedAt, 'export');
    }

    const overlays = this.getOverlaysByIds(Array.from(new Set(selection.overlayIds ?? []))).map(toBundleOverlay);
    const stages = this.getStagesByIds(Array.from(new Set(selection.stageIds ?? []))).map(toBundleStage);
    const automations: BundleAutomation[] = this.getAutomationsByIds(Array.from(new Set(selection.automationIds ?? [])))
      .sort((left, right) => left.order - right.order)
      .map((automation) => ({
        id: automation.id,
        name: automation.name,
        description: automation.description,
        order: automation.order,
        scopeLevel: automation.scopeLevel,
        onScopeExit: automation.onScopeExit,
        loopEnabled: automation.loopEnabled,
        loopCount: automation.loopCount,
        steps: automation.steps,
      }));
    const automationIds = new Set(automations.map((automation) => automation.id));

    // Slide triggers travel with their slides. One that starts an automation
    // goes only when that automation goes too.
    const slideIds = new Set(items.flatMap((item) => item.slides.map((slide) => slide.id)));
    const slideTriggers = this.listTriggerBindings().filter((binding) =>
      (SLIDE_TRIGGER_TYPES as readonly string[]).includes(binding.triggerType) && binding.sourceId !== null && slideIds.has(binding.sourceId)
      && (binding.targetType === 'cue' || automationIds.has(binding.targetId)));

    const cueIds = new Set<Id>(automations.flatMap((automation) => cueIdsInSteps(automation.steps)));
    for (const binding of slideTriggers) if (binding.targetType === 'cue') cueIds.add(binding.targetId);
    const cues: BundleCue[] = this.getCuesByIds(Array.from(cueIds)).map((cue) => ({
      id: cue.id, kind: cue.kind, payload: cue.payload, failurePolicy: cue.failurePolicy,
    }));
    const exportedCueIds = new Set(cues.map((cue) => cue.id));
    const triggers: BundleTrigger[] = slideTriggers
      .filter((binding) => binding.targetType === 'automation' || exportedCueIds.has(binding.targetId))
      .map((binding) => ({
        id: binding.id,
        triggerType: binding.triggerType as BundleTrigger['triggerType'],
        sourceId: binding.sourceId as Id,
        targetType: binding.targetType,
        targetId: binding.targetId,
        config: binding.config,
        enabled: binding.enabled,
      }));

    // A cue's target that stays here travels by name, so the importer can
    // find the one with the same name or ask for it.
    const exportedIds = { overlay: new Set(overlays.map((overlay) => overlay.id)), stage: new Set(stages.map((stage) => stage.id)), automation: automationIds };
    const externalTargets = new Map<string, BundleExternalTarget>();
    const assetIds = collectLinkedMediaAssetIds({ items, themes, overlays, stages });
    const localNames = {
      overlay: () => new Map(this.getOverlays().map((overlay) => [overlay.id, overlay.name])),
      stage: () => new Map(this.getStages().map((stage) => [stage.id, stage.name])),
      automation: () => new Map(this.listAutomations().map((automation) => [automation.id, automation.name])),
    };
    const namesByKind = new Map<string, Map<Id, string>>();
    for (const cue of cues) {
      const target = cueTarget(cue);
      if (!target) continue;
      if (target.kind === 'asset') { assetIds.add(target.id); continue; }
      if (target.kind === 'media' || exportedIds[target.kind].has(target.id)) continue;
      if (!namesByKind.has(target.kind)) namesByKind.set(target.kind, localNames[target.kind]());
      const name = namesByKind.get(target.kind)?.get(target.id);
      if (name !== undefined) externalTargets.set(`${target.kind}:${target.id}`, { kind: target.kind, id: target.id, name });
    }

    const mediaAssets: BundleMediaAsset[] = this.getMediaAssetsByIds(Array.from(assetIds)).map((asset) => ({
      id: asset.id, type: asset.type, name: asset.name, src: asset.src, width: asset.width, height: asset.height, duration: asset.duration,
    }));

    return {
      format: 'cast-deck-bundle',
      version: 4,
      exportedAt,
      items,
      themes,
      overlays,
      stages,
      cues,
      automations,
      triggers,
      mediaAssets,
      externalTargets: Array.from(externalTargets.values()),
      mediaReferences: collectBundleMediaReferences(items, themes, overlays, stages),
    };
  },

  estimateBundleExport(selection: BundleExportSelection): BundleExportEstimate & { sources: string[] } {
    const manifest = this.exportBundle(selection);
    const sources = new Set<string>(manifest.mediaReferences.map((reference) => reference.source));
    for (const asset of manifest.mediaAssets ?? []) sources.add(asset.src);
    return {
      contentCount: manifest.items.length + manifest.themes.length + (manifest.overlays?.length ?? 0) + (manifest.stages?.length ?? 0) + (manifest.automations?.length ?? 0),
      byteSize: Buffer.byteLength(JSON.stringify(manifest)),
      sources: Array.from(sources),
    };
  },

  inspectImportBundle(manifest: BundleManifest): BundleInspection {
    const prepared = this.prepareImportBundle(manifest, 'inspectImportBundle');
    const plan = this.planBundleImport(prepared);
    return {
      exportedAt: prepared.exportedAt,
      contentCount: prepared.items.length + prepared.themes.length + (prepared.overlays?.length ?? 0) + (prepared.stages?.length ?? 0) + (prepared.automations?.length ?? 0),
      conflicts: plan.conflicts,
      connections: plan.connections.map(({ targetId: _targetId, source: _source, ...connection }) => connection),
    };
  },

  finalizeImportBundle(manifest: BundleManifest, input: BundleImportInput): BundleImportResult {
    const working = this.prepareImportBundle(manifest, 'finalizeImportBundle');
    const before = this.getSnapshot();
    const plan = this.planBundleImport(working);
    const decisions = new Map(input.decisions.map((decision) => [decision.key, decision.action]));
    const actionFor = (kind: BundleContentKind, id: Id) => {
      const key = conflictKey(kind, id);
      if (!plan.localIds.has(key)) return 'new' as const;
      return decisions.get(key) ?? 'skip';
    };
    const choices = new Map(input.connections.map((choice) => [choice.key, choice]));

    // A file chosen in the import dialog stands in for every use of the missing one.
    const sourceChanges = new Map<string, string>();
    for (const connection of plan.connections) {
      const replacement = connection.source ? choices.get(connection.key)?.replacementPath : undefined;
      if (connection.source && replacement) sourceChanges.set(connection.source, replacement);
    }
    if (sourceChanges.size > 0) {
      visitBundleMedia(working, ({ source }) => sourceChanges.get(source));
      working.mediaAssets = (working.mediaAssets ?? []).map((asset) => ({ ...asset, src: sourceChanges.get(asset.src) ?? asset.src }));
    }

    const now = nowIso();
    const insertThemeStmtByType: Record<ThemeOwnerType, ReturnType<SqliteDatabase['prepare']>> = {
      presentation: this.db.prepare(SQL.insertPresentationThemes),
      lyric: this.db.prepare(SQL.insertLyricThemes),
      overlay: this.db.prepare(SQL.insertOverlayThemes),
    };
    const insertSlide = this.db.prepare(SQL.insertSlides);
    const insertElement = this.db.prepare(INSERT_SLIDE_ELEMENT_SQL);
    const insertAssetStmtByType: Record<MediaAssetType, ReturnType<SqliteDatabase['prepare']>> = {
      image: this.db.prepare(SQL.insertImageAssets),
      video: this.db.prepare(SQL.insertVideoAssets),
      audio: this.db.prepare(SQL.insertAudioAssets),
    };
    const nextOrderByItemType: Record<ItemType, number> = {
      presentation: (this.db.prepare(SQL.selectPresentations).get() as { next_order: number }).next_order,
      lyric: (this.db.prepare(SQL.selectLyrics).get() as { next_order: number }).next_order,
    };
    const nextOrderByThemeType: Record<ThemeOwnerType, number> = {
      presentation: this.getNextOrderIndex('presentation_themes'),
      lyric: this.getNextOrderIndex('lyric_themes'),
      overlay: this.getNextOrderIndex('overlay_themes'),
    };
    let nextOverlayOrder = this.getNextOrderIndex('overlays');
    let nextStageOrder = (this.db.prepare(SQL.selectStages).get() as { next_order: number }).next_order;
    let nextAutomationOrder = this.getNextOrderIndex('automations');
    let nextMediaOrder = this.getNextMediaAssetOrderIndex();

    const replacedThemes: Array<{ id: Id; themeType: ThemeOwnerType }> = [];
    const cueIdMap = new Map<Id, Id>();
    const assetIdMap = new Map<Id, Id>();
    const usedSources = new Set<string>();

    const tx = this.db.transaction(() => {
      const localAssets = this.getMediaAssets();
      const assets: ImportedMediaAssets = {
        bySource: new Map(localAssets.map((asset) => [`${asset.type}:${asset.src}`, asset.id])),
        byId: new Map(localAssets.map((asset) => [asset.id, asset])),
      };
      const addAsset = (name: string, type: MediaAssetType, src: string, metadata: Pick<BundleMediaAsset, 'width' | 'height' | 'duration'> = { width: null, height: null, duration: null }): Id => {
        const key = `${type}:${src}`;
        const existing = assets.bySource.get(key);
        if (existing) return existing;
        const id = createId();
        insertAssetStmtByType[type].run(id, name, src, metadata.width, metadata.height, metadata.duration, null, nextMediaOrder++, now, now);
        assets.bySource.set(key, id);
        assets.byId.set(id, { type, src });
        return id;
      };
      // Library rows travel by source: the same file here is the same row.
      for (const asset of working.mediaAssets ?? []) assetIdMap.set(asset.id, addAsset(asset.name, asset.type, asset.src, asset));
      // A file that isn't here still gets a library row, so it can be
      // connected once and every use follows. So does a file chosen in its
      // place, as it would if it had been added to the library by hand.
      const replacements = new Set(sourceChanges.values());
      visitBundleMedia(working, ({ source, elementType }) => {
        if (isBrokenMediaSource(source) || replacements.has(source)) addAsset(fileName(source), elementType, source);
      });
      const linkMedia = <T extends { src: string; mediaAssetId?: Id | null }>(media: T, type: 'image' | 'video') => {
        usedSources.add(`${type}:${media.src}`);
        return importMediaLink(media, type, assets);
      };
      const importBackground = (background?: SlideBackground | null): SlideBackground | null => {
        if (background?.type !== 'image' && background?.type !== 'video') return background ?? null;
        return linkMedia(background, background.type);
      };
      const importElements = (elements: readonly SlideElement[], slideId: Id, prefix: string, themeIds?: { record: Map<Id, Id> } | { resolve: ReadonlyMap<Id, Id> }) =>
        elements.map((element, index) => {
          const imported = importElement(element, slideId, `${prefix}:${index}`, now, assets, themeIds);
          visitElementSources(imported, usedSources);
          return imported;
        });

      // Themes first: items point at them.
      const themeIdMap = new Map<Id, Id>();
      const themeElementIds = new Map<Id, Map<Id, Id>>();
      for (const theme of working.themes.slice().sort((left, right) => left.order - right.order || left.name.localeCompare(right.name))) {
        const action = actionFor('theme', theme.id);
        const localId = plan.localIds.get(conflictKey('theme', theme.id));
        if (action === 'skip' && localId) {
          // Items keep the look they had, and use the theme that is here.
          themeIdMap.set(theme.id, localId);
          continue;
        }
        const themeId = action === 'replace' && localId ? localId : createId();
        const slideId = `${themeId}:slide`;
        themeIdMap.set(theme.id, themeId);
        const record = new Map<Id, Id>();
        themeElementIds.set(theme.id, record);
        const elements = importElements(theme.elements, slideId, `${slideId}:theme:${createId()}`, { record });
        if (action === 'replace' && localId) {
          this.db.prepare(`UPDATE ${THEME_TABLE_BY_TYPE[theme.themeType]} SET name = ?, width = ?, height = ?, updated_at = ? WHERE id = ?`)
            .run(theme.name, theme.width, theme.height, now, themeId);
          replacedThemes.push({ id: themeId, themeType: theme.themeType });
        } else {
          insertThemeStmtByType[theme.themeType].run(themeId, theme.name, theme.width, theme.height, nextOrderByThemeType[theme.themeType]++, now, now);
        }
        this.upsertContainerSlide(slideId, themeContainerKind(theme.themeType), themeId, theme.width, theme.height, importBackground(theme.background), now, now);
        this.replaceContainerElements(slideId, elements, now);
      }

      const slideIdMap = new Map<Id, Id>();
      for (const item of working.items.slice().sort((left, right) => left.order - right.order || left.title.localeCompare(right.title))) {
        const action = actionFor(item.type, item.id);
        const localId = plan.localIds.get(conflictKey(item.type, item.id));
        if (action === 'skip' && localId) continue;
        const themeId = item.themeId ? themeIdMap.get(item.themeId) ?? null : null;
        if (item.themeId && !themeId) throw new Error(`Missing imported theme for ${item.title}`);
        const itemId = action === 'replace' && localId ? localId : createId();
        const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[item.type];
        if (action === 'replace' && localId) {
          // Keep the row, so playlists still point at it. Its slides, and the
          // triggers on them, are replaced by the file's.
          const oldSlideIds = (this.db.prepare(`SELECT id FROM slides WHERE ${ownerColumn} = ?`).all(itemId) as Array<{ id: string }>).map((row) => row.id);
          this.deleteRowsByColumn('trigger_bindings', 'source_id', oldSlideIds);
          this.deleteRowsByColumn('slide_elements', 'slide_id', oldSlideIds);
          this.deleteRowsByIds('slides', oldSlideIds);
          if (item.type === 'presentation') this.db.prepare(SQL.updatePresentation).run(item.title, themeId, now, itemId);
          else this.db.prepare(SQL.updateLyric).run(item.title, themeId, item.blankSlideMode ?? 'none', now, itemId);
        } else if (item.type === 'presentation') {
          this.db.prepare(SQL.insertPresentations).run(itemId, item.title, themeId, nextOrderByItemType.presentation++, now, now);
        } else {
          this.db.prepare(SQL.insertLyrics).run(itemId, item.title, themeId, item.blankSlideMode ?? 'none', nextOrderByItemType.lyric++, now, now);
        }

        // A skipped theme keeps its own element ids: slides keep their look, unlinked.
        const resolve = item.themeId ? themeElementIds.get(item.themeId) ?? new Map<Id, Id>() : undefined;
        item.slides
          .slice()
          .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
          .forEach((slide, slideIndex) => {
            const slideId = createId();
            slideIdMap.set(slide.id, slideId);
            const background = slide.background ? importBackground(slide.background) : null;
            insertSlide.run(
              slideId,
              item.type === 'presentation' ? itemId : null,
              item.type === 'lyric' ? itemId : null,
              item.type,
              slide.width,
              slide.height,
              slide.notes,
              background ? JSON.stringify(background) : null,
              slide.backgroundSource ?? 'local',
              slideIndex,
              now,
              now,
            );
            for (const element of importElements(slide.elements, slideId, `${slideId}:element`, resolve ? { resolve } : undefined)) {
              insertElement.run(...slideElementParams(element));
            }
          });
      }

      const overlayIdMap = new Map<Id, Id>();
      for (const overlay of working.overlays ?? []) {
        const action = actionFor('overlay', overlay.id);
        const localId = plan.localIds.get(conflictKey('overlay', overlay.id));
        if (action === 'skip' && localId) { overlayIdMap.set(overlay.id, localId); continue; }
        const overlayId = action === 'replace' && localId ? localId : createId();
        overlayIdMap.set(overlay.id, overlayId);
        const animationJson = JSON.stringify(normalizeOverlayAnimation(overlay.animation));
        if (action === 'replace' && localId) this.db.prepare(SQL.updateOverlay).run(overlay.name, overlay.enabled ? 1 : 0, animationJson, now, overlayId);
        else this.db.prepare(SQL.insertOverlays).run(overlayId, overlay.name, overlay.enabled ? 1 : 0, animationJson, nextOverlayOrder++, now, now);
        const slideId = `${overlayId}:slide`;
        this.upsertContainerSlide(slideId, 'overlay', overlayId, DEFAULT_W, DEFAULT_H, importBackground(overlay.background), now, now);
        this.replaceContainerElements(slideId, importElements(overlay.elements, slideId, `${slideId}:element:${createId()}`), now);
      }

      const stageIdMap = new Map<Id, Id>();
      for (const stage of working.stages ?? []) {
        const action = actionFor('stage', stage.id);
        const localId = plan.localIds.get(conflictKey('stage', stage.id));
        if (action === 'skip' && localId) { stageIdMap.set(stage.id, localId); continue; }
        const stageId = action === 'replace' && localId ? localId : createId();
        stageIdMap.set(stage.id, stageId);
        if (action === 'replace' && localId) this.db.prepare(SQL.updateStage).run(stage.name, stage.width, stage.height, now, stageId);
        else this.db.prepare(SQL.insertStages).run(stageId, stage.name, stage.width, stage.height, nextStageOrder++, now, now);
        const slideId = `${stageId}:slide`;
        this.upsertContainerSlide(slideId, 'stage', stageId, stage.width, stage.height, importBackground(stage.background), now, now);
        this.replaceContainerElements(slideId, importElements(stage.elements, slideId, `${slideId}:element:${createId()}`), now);
      }

      // Automations get their ids before cues: a lifecycle cue can point at one.
      const automationIdMap = new Map<Id, Id>();
      const importedAutomations: Array<{ automation: BundleAutomation; id: Id; replace: boolean }> = [];
      for (const automation of working.automations ?? []) {
        const action = actionFor('automation', automation.id);
        const localId = plan.localIds.get(conflictKey('automation', automation.id));
        if (action === 'skip' && localId) { automationIdMap.set(automation.id, localId); continue; }
        const id = action === 'replace' && localId ? localId : createId();
        automationIdMap.set(automation.id, id);
        importedAutomations.push({ automation, id, replace: action === 'replace' && Boolean(localId) });
      }

      const triggers = (working.triggers ?? []).filter((trigger) => slideIdMap.has(trigger.sourceId));
      const neededCueIds = new Set<Id>(importedAutomations.flatMap(({ automation }) => cueIdsInSteps(automation.steps)));
      for (const trigger of triggers) if (trigger.targetType === 'cue') neededCueIds.add(trigger.targetId);
      const targetMaps: Record<BundleConnectionKind | 'asset', Map<Id, Id>> = {
        overlay: overlayIdMap, stage: stageIdMap, automation: automationIdMap, asset: assetIdMap, media: new Map(),
      };
      const insertCue = this.db.prepare(SQL.insertCues);
      for (const cue of working.cues ?? []) {
        if (!neededCueIds.has(cue.id)) continue;
        const target = cueTarget(cue);
        let payload = cue.payload;
        if (target) {
          const key = `${target.kind}:${target.id}`;
          const connected = targetMaps[target.kind].get(target.id)
            ?? choices.get(key)?.targetId
            ?? plan.matchedTargets.get(key);
          // Not found: the cue keeps the file's id, points at nothing here,
          // and warns where it is used until it is connected.
          if (connected) payload = retargetCue(payload, connected);
        }
        // A slide that came along has a new id here. One that did not stays unknown until it is chosen again.
        const slideId = 'slideId' in payload && slideIdMap.get(payload.slideId);
        if (slideId) payload = { slideId };
        const cueId = createId();
        cueIdMap.set(cue.id, cueId);
        insertCue.run(cueId, cue.kind, JSON.stringify(payload), cue.failurePolicy, now, now);
      }

      const remapSteps = (steps: AutomationStep[]): AutomationStep[] => mapSteps(steps, (step) => {
        if (step.kind !== 'cue') return step as AutomationStep;
        const cueId = cueIdMap.get(step.cueId);
        return cueId ? { ...step, cueId } : null;
      });
      const replacedCueIds = new Set<Id>();
      for (const { automation, id, replace } of importedAutomations) {
        const steps = JSON.stringify(remapSteps(automation.steps));
        if (replace) {
          for (const cueId of cueIdsInSteps(this.getAutomationsByIds([id])[0]?.steps ?? [])) replacedCueIds.add(cueId);
          this.db.prepare(SQL.updateAutomation).run(automation.name, automation.description, automation.scopeLevel, automation.onScopeExit, automation.loopEnabled ? 1 : 0, automation.loopCount, steps, now, id);
        } else {
          this.db.prepare(SQL.insertAutomations).run(id, automation.name, automation.description, automation.scopeLevel, automation.onScopeExit, automation.loopEnabled ? 1 : 0, automation.loopCount, steps, nextAutomationOrder++, now, now);
        }
      }
      // The replaced automation's own cues go too, unless something else still uses them.
      if (replacedCueIds.size > 0) {
        const stillUsed = new Set<Id>((this.db.prepare(SQL.selectCueTriggerTargets).all() as Array<{ target_id: string }>).map((row) => row.target_id));
        for (const row of this.db.prepare(SQL.selectAutomationSteps).all() as Array<{ id: string; steps_json: string }>) {
          for (const cueId of cueIdsInSteps(JSON.parse(row.steps_json) as AutomationStep[])) stillUsed.add(cueId);
        }
        for (const cueId of replacedCueIds) if (!stillUsed.has(cueId)) this.db.prepare(SQL.deleteCue).run(cueId);
      }

      const insertTrigger = this.db.prepare(SQL.insertTriggerBindings);
      for (const trigger of triggers) {
        const targetId = trigger.targetType === 'cue' ? cueIdMap.get(trigger.targetId) : automationIdMap.get(trigger.targetId);
        if (!targetId) continue;
        insertTrigger.run(createId(), trigger.triggerType, slideIdMap.get(trigger.sourceId), trigger.targetType, targetId, JSON.stringify(trigger.config), trigger.enabled ? 1 : 0, now, now);
      }

      // Cues reach their media through library rows.
      for (const cue of working.cues ?? []) {
        const target = cueTarget(cue);
        if (target?.kind !== 'asset' || !cueIdMap.has(cue.id)) continue;
        const asset = working.mediaAssets?.find((candidate) => candidate.id === target.id);
        if (asset) usedSources.add(`${asset.type}:${asset.src}`);
      }
    });

    tx();
    for (const theme of replacedThemes) {
      if (theme.themeType !== 'overlay') this.syncThemeToLinkedItems(theme.id, theme.themeType);
    }

    // What still waits: cues whose target is nowhere here, and files that are missing.
    const pending: BundlePendingConnection[] = [];
    for (const connection of plan.connections) {
      const { targetId: _targetId, source, ...shown } = connection;
      if (connection.kind === 'media' && source) {
        const src = sourceChanges.get(source) ?? source;
        const type = connection.mediaType ?? 'image';
        if (!usedSources.has(`${type}:${src}`) || !isBrokenMediaSource(src)) continue;
        const asset = this.getMediaAssets().find((candidate) => candidate.type === type && candidate.src === src);
        if (asset) pending.push({ ...shown, cueIds: [], mediaAssetId: asset.id });
        continue;
      }
      if (choices.get(connection.key)?.targetId) continue;
      const fileId = connection.key.slice(connection.kind.length + 1);
      const cueIds = (working.cues ?? [])
        .filter((cue) => cueIdMap.has(cue.id) && cueTarget(cue)?.kind === connection.kind && cueTarget(cue)?.id === fileId)
        .map((cue) => cueIdMap.get(cue.id) as Id);
      if (cueIds.length > 0) pending.push({ ...shown, cueIds });
    }

    const snapshot = this.getSnapshot();
    return { snapshot, patch: diffSnapshots(before, snapshot, this.nextPatchVersion()), pending };
  },
});

function visitElementSources(element: SlideElement, sources: Set<string>): void {
  const typed = asTypedSlideElement(element);
  if (typed.type === 'group') typed.payload.children.forEach((child) => visitElementSources(child, sources));
  else if ((typed.type === 'image' || typed.type === 'video') && typeof typed.payload.src === 'string' && typed.payload.src) sources.add(`${typed.type}:${typed.payload.src}`);
}

export const bundlesInternals = defineMethods<BundlesInternals>({
  getBundleItemById(itemId: Id): BundleItem | null {
    const owner = this.resolveItemOwnerRow(itemId);
    if (!owner) return null;

    const table = ITEM_TABLE_BY_TYPE[owner.type];
    const row = this.db.prepare(`SELECT id, title, theme_id, ${owner.type === 'lyric' ? 'blank_slide_mode' : "'none' AS blank_slide_mode"}, order_index FROM ${table} WHERE id = ?`).get(itemId) as
      | { id: string; title: string; theme_id: string | null; blank_slide_mode: Lyric['blankSlideMode']; order_index: number }
      | undefined;
    if (!row) return null;

    const ownerColumn = ITEM_OWNER_COLUMN_BY_TYPE[owner.type];
    const slides = this.db
      .prepare(
        `SELECT id, width, height, notes, background_json, background_source, order_index
         FROM slides
         WHERE ${ownerColumn} = ?
         ORDER BY order_index ASC, created_at ASC`
      )
      .all(itemId) as Array<{ id: string; width: number; height: number; notes: string; background_json: string | null; background_source: string | null; order_index: number }>;
    const slideIds = slides.map((slide) => slide.id);
    const elementsBySlideId = this.getSlideElementsBySlideIdsMap(slideIds, 'exportBundle');

    const bundleSlides = slides.map((slide): BundleSlide => ({
      id: slide.id,
      width: slide.width,
      height: slide.height,
      notes: slide.notes,
      order: slide.order_index,
      background: slide.background_json ? decodeSlideBackgroundJson(slide.background_json, persistedContext('exportBundle', `slides.${slide.id}.background_json`)) : null,
      backgroundSource: (slide.background_source ?? 'local') as SlideBackgroundSource,
      elements: elementsBySlideId.get(slide.id) ?? [],
    }));

    return {
      id: row.id,
      type: owner.type,
      title: row.title,
      themeId: row.theme_id,
      blankSlideMode: owner.type === 'lyric' ? row.blank_slide_mode : undefined,
      order: row.order_index,
      slides: bundleSlides,
    };
  },

  getBundleThemeById(themeId: Id, themeType: ThemeOwnerType): BundleTheme | null {
    const theme = this.getThemeRowById(THEME_TABLE_BY_TYPE[themeType], themeId);
    if (!theme) return null;
    return toBundleTheme(theme, themeType);
  },

  findBundleThemeType(themeId: Id): ThemeOwnerType | null {
    for (const themeType of ['presentation', 'lyric', 'overlay'] as const) {
      if (this.getThemeRowById(THEME_TABLE_BY_TYPE[themeType], themeId)) return themeType;
    }
    return null;
  },

  /**
   * Structural validation is @lumacast/protocol's single named validation
   * entry point for the bundle wire contract; it also converts older
   * versions to the current shape, so callers must use the RETURNED
   * manifest. Then checks the references inside the file that the protocol
   * layer doesn't: themes, cues and trigger slides must be in the file.
   */
  prepareImportBundle(manifest: BundleManifest, operation: string): BundleManifest {
    const validated = cloneBundleManifest(validateBundleManifest(manifest, { boundary: 'bundle-import', operation, path: 'manifest' }));

    const themesById = new Map(validated.themes.map((theme) => [theme.id, theme] as const));
    for (const item of validated.items) {
      if (!item.themeId) continue;
      const theme = themesById.get(item.themeId);
      if (!theme) throw new Error(`Bundle item ${item.title} references a missing theme.`);
      if (theme.themeType !== item.type) throw new Error(`Bundle item ${item.title} has an incompatible theme.`);
      resolveBundleSlides(item, theme, validated.exportedAt, 'import');
    }
    const cueIds = new Set((validated.cues ?? []).map((cue) => cue.id));
    for (const automation of validated.automations ?? []) {
      if (cueIdsInSteps(automation.steps).some((cueId) => !cueIds.has(cueId))) throw new Error(`Bundle automation ${automation.name} uses a missing cue.`);
    }
    const slideIds = new Set(validated.items.flatMap((item) => item.slides.map((slide) => slide.id)));
    const automationIds = new Set((validated.automations ?? []).map((automation) => automation.id));
    for (const trigger of validated.triggers ?? []) {
      const targetFound = trigger.targetType === 'cue' ? cueIds.has(trigger.targetId) : automationIds.has(trigger.targetId);
      if (!slideIds.has(trigger.sourceId) || !targetFound) throw new Error('Bundle trigger references something missing.');
    }
    return validated;
  },

  planBundleImport(manifest: BundleManifest): BundleImportPlan {
    const conflicts: BundleImportConflict[] = [];
    const localIds = new Map<string, Id>();
    const findConflicts = (kind: BundleContentKind, rows: ReadonlyArray<{ id: Id; name: string }>, local: ReadonlyArray<{ id: Id; name: string }>) => {
      for (const row of rows) {
        const match = local.find((candidate) => sameName(candidate.name, row.name));
        if (!match) continue;
        const key = conflictKey(kind, row.id);
        localIds.set(key, match.id);
        conflicts.push({ key, kind, name: row.name });
      }
    };
    const presentations = manifest.items.filter((item) => item.type === 'presentation');
    const lyrics = manifest.items.filter((item) => item.type === 'lyric');
    if (presentations.length > 0) findConflicts('presentation', presentations.map((item) => ({ id: item.id, name: item.title })), this.getPresentations().map((item) => ({ id: item.id, name: item.title })));
    if (lyrics.length > 0) findConflicts('lyric', lyrics.map((item) => ({ id: item.id, name: item.title })), this.getLyrics().map((item) => ({ id: item.id, name: item.title })));
    for (const themeType of ['presentation', 'lyric', 'overlay'] as const) {
      const themes = manifest.themes.filter((theme) => theme.themeType === themeType);
      if (themes.length > 0) findConflicts('theme', themes, this.getThemeRows(THEME_TABLE_BY_TYPE[themeType]));
    }
    const localOverlays = this.getOverlays();
    const localStages = this.getStages();
    const localAutomations = this.listAutomations();
    findConflicts('overlay', manifest.overlays ?? [], localOverlays);
    findConflicts('stage', manifest.stages ?? [], localStages);
    findConflicts('automation', manifest.automations ?? [], localAutomations);
    conflicts.sort((left, right) => CONFLICT_ORDER.indexOf(left.kind) - CONFLICT_ORDER.indexOf(right.kind) || left.name.localeCompare(right.name));

    // Who uses each cue, by name: its automations, or the items whose slides trigger it.
    const cueUsers = new Map<Id, Set<string>>();
    const addUser = (cueId: Id, name: string) => {
      const users = cueUsers.get(cueId) ?? new Set<string>();
      users.add(name);
      cueUsers.set(cueId, users);
    };
    for (const automation of manifest.automations ?? []) for (const cueId of cueIdsInSteps(automation.steps)) addUser(cueId, automation.name);
    const itemBySlideId = new Map(manifest.items.flatMap((item) => item.slides.map((slide) => [slide.id, item.title] as const)));
    for (const trigger of manifest.triggers ?? []) {
      if (trigger.targetType === 'cue') addUser(trigger.targetId, itemBySlideId.get(trigger.sourceId) ?? '');
    }

    const inFile = {
      overlay: new Set((manifest.overlays ?? []).map((overlay) => overlay.id)),
      stage: new Set((manifest.stages ?? []).map((stage) => stage.id)),
      automation: new Set((manifest.automations ?? []).map((automation) => automation.id)),
    };
    const localByKind = { overlay: localOverlays, stage: localStages, automation: localAutomations };
    const externalNames = new Map((manifest.externalTargets ?? []).map((target) => [`${target.kind}:${target.id}`, target.name]));
    const matchedTargets = new Map<string, Id>();
    const connections = new Map<string, BundleImportPlan['connections'][number]>();
    for (const cue of manifest.cues ?? []) {
      const target = cueTarget(cue);
      if (!target || target.kind === 'asset' || target.kind === 'media' || inFile[target.kind].has(target.id)) continue;
      const key = `${target.kind}:${target.id}`;
      const name = externalNames.get(key);
      const local = name === undefined ? undefined : localByKind[target.kind].find((candidate) => sameName(candidate.name, name));
      if (local) { matchedTargets.set(key, local.id); continue; }
      // Something that is here already counts as connected.
      if (localByKind[target.kind].some((candidate) => candidate.id === target.id)) { matchedTargets.set(key, target.id); continue; }
      const connection = connections.get(key) ?? { key, kind: target.kind, name: name ?? `Unnamed ${target.kind}`, usedIn: [] };
      for (const user of cueUsers.get(cue.id) ?? []) if (user && !connection.usedIn.includes(user)) connection.usedIn.push(user);
      connections.set(key, connection);
    }

    // Media files that are neither in the file nor on this computer.
    const included = new Set((manifest.mediaFiles ?? []).map((file) => file.source));
    const missing = (source: string) => !included.has(source) && isBrokenMediaSource(source);
    const addMedia = (source: string, type: MediaAssetType, name: string, user: string | undefined) => {
      const key = mediaKey(source);
      const connection = connections.get(key) ?? { key, kind: 'media' as const, name, usedIn: [], mediaType: type, source };
      if (user && !connection.usedIn.includes(user)) connection.usedIn.push(user);
      connections.set(key, connection);
    };
    const assetsBySource = new Map((manifest.mediaAssets ?? []).map((asset) => [asset.src, asset]));
    visitBundleMedia(manifest, ({ source, elementType }, owner) => {
      if (missing(source)) addMedia(source, elementType, assetsBySource.get(source)?.name ?? fileName(source), owner.itemTitle ?? owner.themeName ?? owner.overlayName ?? owner.stageName);
    });
    for (const cue of manifest.cues ?? []) {
      const target = cueTarget(cue);
      if (target?.kind !== 'asset') continue;
      const asset = manifest.mediaAssets?.find((candidate) => candidate.id === target.id);
      if (!asset || !missing(asset.src)) continue;
      if (!cueUsers.has(cue.id)) addMedia(asset.src, asset.type, asset.name, undefined);
      for (const user of cueUsers.get(cue.id) ?? []) addMedia(asset.src, asset.type, asset.name, user);
    }

    return { conflicts, localIds, connections: Array.from(connections.values()), matchedTargets };
  },

  inferImportedMediaAssetType(
    elementTypes: Array<'image' | 'video'>,
    src: string,
  ): MediaAsset['type'] {
    // The picker validates the replacement against the required kind. Its
    // filename may have a misleading extension or no extension at all.
    if (elementTypes.length === 1) return elementTypes[0];
    const extension = path.extname(src).toLowerCase();
    if (extension === '.mp4' || extension === '.mov' || extension === '.webm' || extension === '.m4v') {
      return 'video';
    }
    return 'image';
  },
});
