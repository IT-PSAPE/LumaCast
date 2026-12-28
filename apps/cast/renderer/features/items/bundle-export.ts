import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import type { BundleExportSelection } from '@lumacast/protocol';
import { useCast } from '../../contexts/app-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { castApi } from '@renderer/runtime/cast-gateway';
import { readableError } from '@renderer/runtime/readable-error';

/** The kinds a .cst file carries, in the order the export list shows them. Playlists stay on this computer. */
export type ExportKind = 'presentation' | 'lyric' | 'theme' | 'overlay' | 'stage' | 'automation';

export const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  presentation: 'Presentations',
  lyric: 'Lyrics',
  theme: 'Themes',
  overlay: 'Overlays',
  stage: 'Stages',
  automation: 'Automations',
};

export interface ExportGroup {
  kind: ExportKind;
  label: string;
  items: ReadonlyArray<{ id: Id; name: string }>;
}

export type ExportPicks = Readonly<Record<ExportKind, ReadonlySet<Id>>>;

const EMPTY_PICKS: ExportPicks = {
  presentation: new Set(), lyric: new Set(), theme: new Set(), overlay: new Set(), stage: new Set(), automation: new Set(),
};

/** Every exportable thing in the project, by kind. Kinds with nothing in them are left out. */
export function useExportGroups(): ExportGroup[] {
  const { presentations, lyrics, presentationThemes, lyricThemes, overlayThemes, overlays, stages, automations } = useProjectContent();
  return useMemo(() => {
    const groups: ExportGroup[] = [
      { kind: 'presentation', label: EXPORT_KIND_LABELS.presentation, items: presentations.map((item) => ({ id: item.id, name: item.title })) },
      { kind: 'lyric', label: EXPORT_KIND_LABELS.lyric, items: lyrics.map((item) => ({ id: item.id, name: item.title })) },
      { kind: 'theme', label: EXPORT_KIND_LABELS.theme, items: [...presentationThemes, ...lyricThemes, ...overlayThemes].map((theme) => ({ id: theme.id, name: theme.name })) },
      { kind: 'overlay', label: EXPORT_KIND_LABELS.overlay, items: overlays.map((overlay) => ({ id: overlay.id, name: overlay.name })) },
      { kind: 'stage', label: EXPORT_KIND_LABELS.stage, items: stages.map((stage) => ({ id: stage.id, name: stage.name })) },
      { kind: 'automation', label: EXPORT_KIND_LABELS.automation, items: automations.map((automation) => ({ id: automation.id, name: automation.name })) },
    ];
    return groups.filter((group) => group.items.length > 0);
  }, [automations, lyricThemes, lyrics, overlayThemes, overlays, presentationThemes, presentations, stages]);
}

export function pickEverything(groups: readonly ExportGroup[]): ExportPicks {
  const picks = { ...EMPTY_PICKS } as Record<ExportKind, ReadonlySet<Id>>;
  for (const group of groups) picks[group.kind] = new Set(group.items.map((item) => item.id));
  return picks;
}

/** The given items, plus the themes they use, so the theme travels with them. */
export function pickItems(itemRefs: readonly ItemRef[], themeIdFor: (itemRef: ItemRef) => Id | null): ExportPicks {
  const picks = { ...EMPTY_PICKS } as Record<ExportKind, Set<Id>>;
  for (const kind of Object.keys(EMPTY_PICKS) as ExportKind[]) picks[kind] = new Set();
  for (const itemRef of itemRefs) {
    picks[itemRef.type].add(itemRef.id);
    const themeId = themeIdFor(itemRef);
    if (themeId) picks.theme.add(themeId);
  }
  return picks;
}

/** Drops picks for things no longer in the project, so a deleted item is neither counted nor exported. */
export function keepExisting(picks: ExportPicks, groups: readonly ExportGroup[]): ExportPicks {
  const existing = new Map(groups.map((group) => [group.kind, new Set(group.items.map((item) => item.id))]));
  const kept: Record<ExportKind, ReadonlySet<Id>> = { ...EMPTY_PICKS };
  for (const kind of Object.keys(picks) as ExportKind[]) {
    const ids = existing.get(kind);
    kept[kind] = ids ? new Set([...picks[kind]].filter((id) => ids.has(id))) : new Set();
  }
  return kept;
}

export function countPicks(picks: ExportPicks): number {
  return Object.values(picks).reduce((total, ids) => total + ids.size, 0);
}

export function toBundleExportSelection(picks: ExportPicks, includeMedia: boolean): BundleExportSelection {
  return {
    itemIds: [...picks.presentation, ...picks.lyric],
    themeIds: [...picks.theme],
    overlayIds: [...picks.overlay],
    stageIds: [...picks.stage],
    automationIds: [...picks.automation],
    includeMedia,
  };
}

/** "24 MB", "1.4 GB". Rounded: the media part is an estimate. */
export function formatBundleSize(bytes: number): string {
  const kb = bytes / 1024;
  const mb = kb / 1024;
  const gb = mb / 1024;
  if (gb >= 1) return `${gb.toFixed(1).replace(/\.0$/, '')} GB`;
  if (mb >= 1) return `${Math.round(mb)} MB`;
  return `${Math.max(1, Math.round(kb))} KB`;
}

/** "86 items, about 1.4 GB". Until the size is known, just the count. */
export function describeExport(count: number, byteSize: number | null): string {
  if (count === 0) return 'Nothing selected';
  const items = `${count} ${count === 1 ? 'item' : 'items'}`;
  return byteSize === null ? items : `${items}, about ${formatBundleSize(byteSize)}`;
}

/**
 * The picks, the media switch, the size estimate (refreshed shortly after
 * either changes) and the save-and-write action, shared by Settings and the
 * library's Export dialog.
 */
/**
 * The picks follow `defaultPicks` (as the project changes) until the person
 * changes one; from then on they are theirs, less anything since deleted.
 */
export function useBundleExport(groups: readonly ExportGroup[], defaultPicks: ExportPicks, initialIncludeMedia = true) {
  const { setStatusText } = useCast();
  const [chosen, setChosen] = useState<ExportPicks | null>(null);
  const picks = useMemo(() => (chosen ? keepExisting(chosen, groups) : defaultPicks), [chosen, defaultPicks, groups]);
  const [includeMedia, setIncludeMedia] = useState(initialIncludeMedia);
  const [byteSize, setByteSize] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = countPicks(picks);
  const selection = useMemo(() => toBundleExportSelection(picks, includeMedia), [includeMedia, picks]);
  const selectionKey = JSON.stringify(selection);
  const latestRequest = useRef(0);

  useEffect(() => {
    const request = ++latestRequest.current;
    setByteSize(null);
    if (count === 0) return undefined;
    const timer = window.setTimeout(() => {
      castApi.estimateBundleExport(JSON.parse(selectionKey) as BundleExportSelection)
        .then((estimate) => { if (latestRequest.current === request) setByteSize(estimate.byteSize); })
        .catch(() => { /* The sentence falls back to the count alone. */ });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [count, selectionKey]);

  function toggleItem(kind: ExportKind, id: Id) {
    const next = new Set(picks[kind]);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen({ ...picks, [kind]: next });
  }

  function setKind(group: ExportGroup, picked: boolean) {
    setChosen({ ...picks, [group.kind]: picked ? new Set(group.items.map((item) => item.id)) : new Set() });
  }

  /** Asks where to save, then writes the file. Resolves true once written, false when cancelled. */
  async function exportToFile(suggestedName: string): Promise<boolean> {
    if (count === 0 || exporting) return false;
    setExporting(true);
    setError(null);
    try {
      const filePath = await castApi.chooseBundleExportPath(suggestedName);
      if (!filePath) return false;
      const result = await castApi.exportBundle(filePath, selection);
      setStatusText(`Exported ${result.contentCount} ${result.contentCount === 1 ? 'item' : 'items'}.`);
      return true;
    } catch (error) {
      setError(readableError(error));
      return false;
    } finally {
      setExporting(false);
    }
  }

  return {
    picks, count, includeMedia, byteSize, exporting, error,
    summary: describeExport(count, byteSize),
    toggleItem, setKind, setIncludeMedia, exportToFile, clearError: () => setError(null),
  };
}
