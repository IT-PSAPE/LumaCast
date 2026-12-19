import { useCallback, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, ItemType, ThemeOwnerType } from '@lumacast/composition';
import type { EditorThemeSource } from '@lumacast/canvas';
import { useThemeFamily, type ThemeFamilyState } from './use-theme-family';
import { useProjectContent, type ThemeDraftOverride, type ThemeDraftProjection } from '../use-project-content';
import { useWorkbench } from '../workbench-context';

import type { MutatePatch, SetStatusText, ThemeApplyTarget, ThemeEditorValue } from './asset-editor-types';
import { castApi } from '@renderer/runtime/cast-gateway';

const THEME_OWNER_TYPES: readonly ThemeOwnerType[] = ['presentation', 'lyric', 'overlay'];

export function useThemeEditorValue({ persistedPresentationThemes, persistedLyricThemes, persistedOverlayThemes, workbenchMode, presentationsById, lyricsById, pushDeckChangesRef, mutatePatch, setStatusText }: {
  persistedPresentationThemes: ReturnType<typeof useProjectContent>['presentationThemes'];
  persistedLyricThemes: ReturnType<typeof useProjectContent>['lyricThemes'];
  persistedOverlayThemes: ReturnType<typeof useProjectContent>['overlayThemes'];
  workbenchMode: ReturnType<typeof useWorkbench>['state']['workbenchMode'];
  presentationsById: ReturnType<typeof useProjectContent>['presentationsById'];
  lyricsById: ReturnType<typeof useProjectContent>['lyricsById'];
  pushDeckChangesRef: { current: () => Promise<void> };
  mutatePatch: MutatePatch;
  setStatusText: SetStatusText;
}): { themeValue: ThemeEditorValue; themeForItem: (itemRef: ItemRef, themeId: Id) => EditorThemeSource | null; themeDraftProjection: ThemeDraftProjection } {
  const [themeType, setThemeType] = useState<ThemeOwnerType>('presentation');
  const [themeNameFocusRequest, setThemeNameFocusRequest] = useState(0);
  // Maps temporary (client-generated) theme IDs to their persisted IDs after push,
  // shared across all families since ids are unique across them in practice.
  const tempToPersistedIdMapRef = useRef(new Map<Id, Id>());
  // Holds in-flight apply operations keyed by target+theme so a duplicate
  // invocation awaits the same promise instead of starting a second mutation.
  const applyPromiseRef = useRef(new Map<string, Promise<void>>());

  const presentationThemeFamily = useThemeFamily('presentation', persistedPresentationThemes, workbenchMode, mutatePatch, setStatusText, tempToPersistedIdMapRef);
  const lyricThemeFamily = useThemeFamily('lyric', persistedLyricThemes, workbenchMode, mutatePatch, setStatusText, tempToPersistedIdMapRef);
  const overlayThemeFamily = useThemeFamily('overlay', persistedOverlayThemes, workbenchMode, mutatePatch, setStatusText, tempToPersistedIdMapRef);

  const pickFamily = useCallback((type: ThemeOwnerType): ThemeFamilyState => {
    if (type === 'presentation') return presentationThemeFamily;
    if (type === 'lyric') return lyricThemeFamily;
    return overlayThemeFamily;
  }, [lyricThemeFamily, overlayThemeFamily, presentationThemeFamily]);

  const activeFamily = pickFamily(themeType);

  const requestThemeNameFocus = useCallback((themeId: Id) => {
    activeFamily.setCurrentThemeId(themeId);
    setThemeNameFocusRequest((v) => v + 1);
  }, [activeFamily]);

  const openThemeEditor = useCallback((nextThemeType: ThemeOwnerType, themeId: Id) => {
    setThemeType(nextThemeType);
    pickFamily(nextThemeType).setCurrentThemeId(themeId);
  }, [pickFamily]);

  const createThemeAction = useCallback((nextThemeType: ThemeOwnerType) => {
    setThemeType(nextThemeType);
    pickFamily(nextThemeType).createTheme();
  }, [pickFamily]);

  // Finds which family currently knows about `themeId` — either as an
  // already-persisted row or as a staged (unsaved) draft — without requiring
  // the caller to say which independent theme table it lives
  // in. Callers outside the theme editor (navigation's create-item flow, the
  // per-item inspector) only ever hold a bare theme id.
  const findFamilyForThemeId = useCallback((themeId: Id): ThemeFamilyState | null => {
    for (const type of THEME_OWNER_TYPES) {
      const family = pickFamily(type);
      const isStaged = family.stagedThemes?.some((t) => t.id === themeId) ?? false;
      const isPersisted = family.persistedThemes.some((t) => t.id === themeId);
      if (isStaged || isPersisted) return family;
    }
    return null;
  }, [pickFamily]);

  const resolveThemeIdForMutation = useCallback(async (themeId: Id): Promise<Id> => {
    const mapped = tempToPersistedIdMapRef.current.get(themeId);
    if (mapped) return mapped;
    const family = findFamilyForThemeId(themeId);
    if (!family) return themeId;
    if (family.hasPendingChanges) {
      await family.pushChanges();
    }
    // Newly created staged themes were recorded in the temp->persisted map;
    // every other theme keeps its own id as the persisted id.
    return tempToPersistedIdMapRef.current.get(themeId) ?? themeId;
  }, [findFamilyForThemeId]);

  const applyThemeToTarget = useCallback(async (themeId: Id, target: ThemeApplyTarget) => {
    const applyKey = target.type === 'item'
      ? `item:${target.itemRef.type}:${target.itemRef.id}:${themeId}`
      : `overlay:${target.overlayId}:${themeId}`;
    const inFlight = applyPromiseRef.current.get(applyKey);
    if (inFlight) return inFlight;
    const run = (async () => {
      const resolvedThemeId = await resolveThemeIdForMutation(themeId);
      if (target.type === 'item') {
        await mutatePatch(() => castApi.applyThemeToItem(resolvedThemeId, target.itemRef));
        setStatusText('Applied theme to item');
        return;
      }
      await mutatePatch(() => castApi.applyThemeToOverlay(resolvedThemeId, target.overlayId));
      setStatusText('Applied theme to overlay');
    })();
    applyPromiseRef.current.set(applyKey, run);
    try {
      return await run;
    } finally {
      applyPromiseRef.current.delete(applyKey);
    }
  }, [mutatePatch, resolveThemeIdForMutation, setStatusText]);

  // Staged-overlaid theme lookup for one item: staged drafts first (what the
  // user currently sees), then the persisted family row.
  const themeForItem = useCallback((itemRef: ItemRef, themeId: Id): EditorThemeSource | null => {
    const themes = itemRef.type === 'presentation'
      ? presentationThemeFamily.themes
      : lyricThemeFamily.themes;
    return themes.find((theme) => theme.id === themeId) ?? null;
  }, [lyricThemeFamily.themes, presentationThemeFamily.themes]);

  const detachThemeFromItem = useCallback(async (itemRef: ItemRef) => {
    const item = itemRef.type === 'presentation'
      ? presentationsById.get(itemRef.id)
      : lyricsById.get(itemRef.id);
    if (item?.themeId) await resolveThemeIdForMutation(item.themeId);
    await pushDeckChangesRef.current();
    // The repository materializes the current appearance and removes the link atomically.
    await mutatePatch(() => castApi.detachThemeFromItem(itemRef));
    setStatusText('Detached theme from item');
  }, [lyricsById, mutatePatch, presentationsById, pushDeckChangesRef, resolveThemeIdForMutation, setStatusText]);

  const syncLinkedItems = useCallback(async (themeId: Id, itemType: ItemType) => {
    const resolvedId = await resolveThemeIdForMutation(themeId);
    if (!resolvedId) {
      throw new Error('Failed to resolve theme before sync. Theme persistence may have failed.');
    }
    await mutatePatch(() => castApi.syncThemeToLinkedItems(resolvedId, itemType));
    setStatusText('Synced linked items to theme');
  }, [resolveThemeIdForMutation, mutatePatch, setStatusText]);

  const deleteThemeAction = useCallback((themeIdToDelete: Id) => {
    const family = findFamilyForThemeId(themeIdToDelete);
    if (family) {
      family.deleteTheme(themeIdToDelete);
      return;
    }
    // Unknown id — no family owns it, so there is nothing to delete.
  }, [findFamilyForThemeId]);

  const duplicateThemeAction = useCallback((themeIdToDuplicate: Id) => {
    const family = findFamilyForThemeId(themeIdToDuplicate);
    if (family) {
      family.duplicateTheme(themeIdToDuplicate);
    }
  }, [findFamilyForThemeId]);

  const renameThemeAction = useCallback((themeIdToRename: Id, name: string) => {
    const family = findFamilyForThemeId(themeIdToRename);
    if (family) {
      family.renameTheme(themeIdToRename, name);
    }
  }, [findFamilyForThemeId]);

  const reorderThemeAction = useCallback(async (themeIdToReorder: Id, newOrder: number) => {
    const family = findFamilyForThemeId(themeIdToReorder);
    if (family) {
      await family.reorderTheme(themeIdToReorder, newOrder);
    }
  }, [findFamilyForThemeId]);

  const themesByType = useMemo<Record<ThemeOwnerType, EditorThemeSource[]>>(() => ({
    presentation: presentationThemeFamily.themes,
    lyric: lyricThemeFamily.themes,
    overlay: overlayThemeFamily.themes,
  }), [lyricThemeFamily.themes, overlayThemeFamily.themes, presentationThemeFamily.themes]);

  const themeValue = useMemo<ThemeEditorValue>(() => ({
    themeType,
    setThemeType,
    themes: activeFamily.themes,
    themesByType,
    currentThemeId: activeFamily.currentThemeId,
    currentTheme: activeFamily.currentTheme,
    hasPendingChanges: activeFamily.hasPendingChanges,
    isPushingChanges: activeFamily.isPushingChanges,
    canUndo: activeFamily.canUndo,
    canRedo: activeFamily.canRedo,
    undoDraft: activeFamily.undoDraft,
    redoDraft: activeFamily.redoDraft,
    withHistoryBatch: activeFamily.withHistoryBatch,
    nameFocusRequest: themeNameFocusRequest,
    setCurrentThemeId: activeFamily.setCurrentThemeId,
    openThemeEditor,
    updateThemeDraft: activeFamily.updateThemeDraft,
    replaceThemeElements: activeFamily.replaceThemeElements,
    createTheme: createThemeAction,
    applyThemeToTarget,
    resolveThemeIdForMutation,
    detachThemeFromItem,
    syncLinkedItems,
    deleteTheme: deleteThemeAction,
    duplicateTheme: duplicateThemeAction,
    renameTheme: renameThemeAction,
    reorderTheme: reorderThemeAction,
    requestNameFocus: requestThemeNameFocus,
    pushChanges: activeFamily.pushChanges,
  }), [
    activeFamily, applyThemeToTarget, createThemeAction, deleteThemeAction, detachThemeFromItem,
    duplicateThemeAction, openThemeEditor, renameThemeAction, reorderThemeAction, requestThemeNameFocus,
    resolveThemeIdForMutation, syncLinkedItems, themesByType, themeNameFocusRequest, themeType,
  ]);

  // ── Theme draft projection (live linked slides) ──
  //
  // Publishes staged theme drafts for the projection port in
  // use-project-content: linked slides resolve drafts immediately instead of
  // waiting for the leave/push persist. Null per family when that family has
  // no staged buffer, so the memo below (and every downstream consumer)
  // keeps its references when nothing is being edited.

  const themeDraftProjection = useMemo<ThemeDraftProjection>(() => ({
    presentation: toDraftOverrideMap(presentationThemeFamily.stagedThemes),
    lyric: toDraftOverrideMap(lyricThemeFamily.stagedThemes),
    overlay: toDraftOverrideMap(overlayThemeFamily.stagedThemes),
  }), [
    lyricThemeFamily.stagedThemes,
    overlayThemeFamily.stagedThemes,
    presentationThemeFamily.stagedThemes,
  ]);

  return { themeValue, themeForItem, themeDraftProjection };
}

function toDraftOverrideMap(staged: EditorThemeSource[] | null): ReadonlyMap<Id, ThemeDraftOverride> | null {
  if (!staged) return null;
  const map = new Map<Id, ThemeDraftOverride>();
  for (const theme of staged) {
    map.set(theme.id, { id: theme.id, elements: theme.elements, background: theme.background, updatedAt: theme.updatedAt });
  }
  return map;
}
