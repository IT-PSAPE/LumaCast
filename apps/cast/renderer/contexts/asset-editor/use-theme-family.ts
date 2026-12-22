import { useCallback, useEffect, useRef } from 'react';
import { createDefaultThemeElements } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { SlideBackground, SlideElement, ThemeOwnerType, GroupElementPayload } from '@lumacast/composition';
import type { EditorThemeSource } from '@lumacast/canvas';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import type { WorkbenchMode } from '../../types/ui';
import { cloneElements, mergeItem, moveStagedItem, rebaseElements } from '../../utils/staged-editor-utils';
import { createId } from '../../utils/create-id';
import { useStagedCollection } from '../../hooks/use-staged-collection';
import { castApi } from '@renderer/runtime/cast-gateway';
import type { HistoryOptions } from '../app-store';
import { commitPatch } from '../committed-patch';
import { createHistoryBatchId } from '../history-batch';

function generateDeterministicCopyName(baseName: string, existingNames: Set<string>): string {
  const candidate = `${baseName} Copy`;
  if (!existingNames.has(candidate.toLowerCase())) return candidate;
  let counter = 2;
  while (existingNames.has(`${baseName} Copy ${counter}`.toLowerCase())) {
    counter += 1;
  }
  return `${baseName} Copy ${counter}`;
}

export interface ThemeDraftInput {
  id: Id;
  name?: string;
  background?: SlideBackground | null;
  elements?: SlideElement[];
}

// Internal per-family theme state (#219 decision D2: four independent theme
// tables, no merged `Theme` union or `kind` discriminant). One instance of
// this is built per `ThemeOwnerType` below via `useThemeFamily` — all four
// theme entities share the same structural shape (`EditorThemeSource`), so a
// single generic hook covers every family instead of four hand-copied
// implementations.
export interface ThemeFamilyState {
  themeType: ThemeOwnerType;
  themes: EditorThemeSource[];
  persistedThemes: EditorThemeSource[];
  stagedThemes: EditorThemeSource[] | null;
  currentThemeId: Id | null;
  currentTheme: EditorThemeSource | null;
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoDraft: () => void;
  redoDraft: () => void;
  withHistoryBatch: <R>(batchId: string | undefined, action: () => R) => R;
  setCurrentThemeId: (themeId: Id | null) => void;
  updateThemeDraft: (input: ThemeDraftInput, from?: SlideElement[]) => void;
  replaceThemeElements: (elements: SlideElement[], from: SlideElement[]) => void;
  createTheme: () => void;
  duplicateTheme: (themeId: Id) => void;
  deleteTheme: (themeId: Id) => void;
  renameTheme: (themeId: Id, name: string) => void;
  reorderTheme: (themeId: Id, newOrder: number) => Promise<void>;
  pushChanges: () => Promise<Id | null>;
}

export function pickThemeArray(snapshot: AppSnapshot, themeType: ThemeOwnerType): EditorThemeSource[] {
  if (themeType === 'presentation') return snapshot.presentationThemes;
  if (themeType === 'lyric') return snapshot.lyricThemes;
  return snapshot.overlayThemes;
}

const THEME_TABLES = { presentation: 'presentationThemes', lyric: 'lyricThemes', overlay: 'overlayThemes' } as const;

export function defaultThemeName(themeType: ThemeOwnerType): string {
  if (themeType === 'lyric') return 'New Lyric Theme';
  if (themeType === 'overlay') return 'New Overlay Theme';
  return 'New Presentation Theme';
}

export function useThemeFamily(
  themeType: ThemeOwnerType,
  persistedThemes: EditorThemeSource[],
  workbenchMode: WorkbenchMode,
  mutatePatch: (action: () => Promise<SnapshotPatch>, history?: HistoryOptions) => Promise<AppSnapshot>,
  setStatusText: (text: string) => void,
  tempToPersistedIdMapRef: React.MutableRefObject<Map<Id, Id>>,
): ThemeFamilyState {
  const staged = useStagedCollection<EditorThemeSource>({
    persistedItems: persistedThemes,
    signatureOf: themeSignature,
    combine: mergeItem,
    workbenchModeKey: 'theme-editor',
    currentWorkbenchMode: workbenchMode,
  });

  const themes = staged.items;

  const updateThemeDraft = useCallback((input: ThemeDraftInput, from?: SlideElement[]) => {
    staged.setStagedItems((current, persisted) => {
      const source = current ?? persisted;
      return source.map((theme) => (
        theme.id === input.id
          ? {
            ...theme,
            name: input.name ?? theme.name,
            background: 'background' in input ? input.background : theme.background,
            elements: input.elements ? rebaseElements(input.elements, from ?? theme.elements, theme.elements) : theme.elements,
            updatedAt: new Date().toISOString(),
          }
          : theme
      ));
    });
  }, [staged]);

  const replaceThemeElements = useCallback((elements: SlideElement[], from: SlideElement[]) => {
    if (!staged.currentItemId) return;
    updateThemeDraft({ id: staged.currentItemId, elements }, from);
  }, [staged.currentItemId, updateThemeDraft]);

  const createTheme = useCallback(() => {
    const now = new Date().toISOString();
    const id = createId();
    const slideId = `${id}:slide`;
    const draft: EditorThemeSource = {
      id,
      slideId,
      name: defaultThemeName(themeType),
      width: 1920,
      height: 1080,
      order: (themes.at(-1)?.order ?? -1) + 1,
      elements: createDefaultThemeElements(themeType, slideId, now),
      createdAt: now,
      updatedAt: now,
    };
    staged.setStagedItems((current, persisted) => [...(current ?? persisted), draft]);
    staged.setCurrentItemId(draft.id);
    setStatusText('Created theme');
  }, [setStatusText, staged, themeType, themes]);

  const duplicateTheme = useCallback((themeId: Id) => {
    const sourceTheme = themes.find((t) => t.id === themeId) ?? null;
    if (!sourceTheme) return;
    const now = new Date().toISOString();
    const newId = createId();
    const newSlideId = `${newId}:slide`;
    const clonedTheme = cloneTheme(sourceTheme);
    const existingNames = new Set(themes.map((t) => t.name.toLowerCase()));

    // Recursively clone elements with new collision-free IDs
    const cloneElementsRecursive = (elements: SlideElement[], parentSlideId: string): SlideElement[] => {
      return elements.map((el) => {
        const newElementId = createId();
        const cloned: SlideElement = {
          ...el,
          id: newElementId,
          slideId: parentSlideId,
          // Note: we preserve sourceThemeElementId as it should point to the original theme element
          // The original theme element IDs are the stable source IDs
        };
        if (cloned.type === 'group') {
          const groupPayload = cloned.payload as GroupElementPayload;
          cloned.payload = {
            ...groupPayload,
            children: cloneElementsRecursive(groupPayload.children ?? [], parentSlideId),
          };
        }
        return cloned;
      });
    };

    const duplicate: EditorThemeSource = {
      ...clonedTheme,
      id: newId,
      slideId: newSlideId,
      name: generateDeterministicCopyName(sourceTheme.name, existingNames),
      order: (themes.at(-1)?.order ?? -1) + 1,
      background: sourceTheme.background ? JSON.parse(JSON.stringify(sourceTheme.background)) : undefined,
      elements: cloneElementsRecursive(clonedTheme.elements, newSlideId),
      createdAt: now, updatedAt: now,
    };
    staged.setStagedItems((current, persisted) => [...(current ?? persisted), duplicate]);
    staged.setCurrentItemId(duplicate.id);
    setStatusText('Duplicated theme');
  }, [setStatusText, staged, themes]);

  const renameTheme = useCallback((themeId: Id, name: string) => {
    updateThemeDraft({ id: themeId, name });
  }, [updateThemeDraft]);

  const deleteTheme = useCallback((themeId: Id) => {
    staged.setStagedItems((current, persisted) => (current ?? persisted).filter((t) => t.id !== themeId));
    staged.setCurrentItemId((current) => (current === themeId ? null : current));
    setStatusText('Deleted theme');
  }, [setStatusText, staged]);

  const reorderTheme = useCallback(async (themeId: Id, newOrder: number) => {
    // Keep an open staged buffer in step with the write so the visible list
    // (staged ?? persisted) does not flip back when the patch lands.
    staged.setStagedItems((current) => (current ? moveStagedItem(current, themeId, newOrder) : current));
    await mutatePatch(() => castApi.setThemeOrder(themeId, themeType, newOrder));
    setStatusText('Reordered theme');
  }, [mutatePatch, setStatusText, staged, themeType]);

  // Holds the current in-flight push promise so concurrent callers await the same one.
  const pushPromiseRef = useRef<Promise<Id | null> | null>(null);

  const pushChanges = useCallback(async (): Promise<Id | null> => {
    if (pushPromiseRef.current) return pushPromiseRef.current;
    if (!staged.stagedItems || staged.isPushingChanges) return staged.currentItemId;

    const doPush = async (): Promise<Id | null> => {
      const stagedThemes = staged.stagedItems;
      if (!stagedThemes) return staged.currentItemId;
      if (!staged.hasPendingChanges) {
        staged.setStagedItems(null);
        return staged.currentItemId;
      }

      staged.setIsPushingChanges(true);
      const createdByDraftId = new Map<Id, EditorThemeSource>();
      try {
        const history = { batchId: createHistoryBatchId(), label: 'save theme changes' };
        let resolvedCurrentThemeId = staged.currentItemId;
        let knownThemes = persistedThemes;
        const persistedById = new Map(persistedThemes.map((t) => [t.id, t]));
        const stagedById = new Map(stagedThemes.map((t) => [t.id, t]));

        for (const theme of persistedThemes) {
          if (stagedById.has(theme.id)) continue;
          const next = await mutatePatch(() => castApi.deleteTheme(theme.id, themeType), history);
          knownThemes = pickThemeArray(next, themeType);
        }
        for (const theme of stagedThemes) {
          if (persistedById.has(theme.id)) continue;
          const committed = await commitPatch(mutatePatch, () => castApi.createTheme({
            name: theme.name, themeType, width: theme.width, height: theme.height,
            background: theme.background,
            elements: cloneElements(theme.elements),
          }), history);
          const createdTheme = committed.upserts[THEME_TABLES[themeType]]?.[0];
          if (createdTheme) {
            createdByDraftId.set(theme.id, createdTheme);
            knownThemes = [...knownThemes, createdTheme];
            tempToPersistedIdMapRef.current.set(theme.id, createdTheme.id);
            if (resolvedCurrentThemeId === theme.id) resolvedCurrentThemeId = createdTheme.id;
          }
        }
        for (const theme of stagedThemes) {
          if (!persistedById.has(theme.id)) continue;
          const persisted = persistedById.get(theme.id);
          if (!persisted || themeSignature(theme) === themeSignature(persisted)) continue;
          const next = await mutatePatch(() => castApi.updateTheme({
            id: theme.id, themeType, name: theme.name, width: theme.width, height: theme.height,
            background: theme.background,
            elements: cloneElements(theme.elements),
          }), history);
          knownThemes = pickThemeArray(next, themeType);
        }

        staged.setStagedItems(null);
        const currentStillExists = resolvedCurrentThemeId ? knownThemes.some((t) => t.id === resolvedCurrentThemeId) : false;
        if (!resolvedCurrentThemeId || !currentStillExists) resolvedCurrentThemeId = knownThemes[0]?.id ?? null;
        staged.setCurrentItemId(resolvedCurrentThemeId);
        setStatusText('Theme changes pushed');
        return resolvedCurrentThemeId;
      } catch (error) {
        // What was created stays created. The draft continues from there, so a retry does not add it again.
        if (createdByDraftId.size > 0) {
          const createdIds = new Set([...createdByDraftId.values()].map((theme) => theme.id));
          staged.setStagedItems((current) => current
            ?.filter((theme) => !createdIds.has(theme.id))
            .map((theme) => createdByDraftId.get(theme.id) ?? theme) ?? null);
          staged.setCurrentItemId((current) => (current && createdByDraftId.get(current)?.id) ?? current);
        }
        throw error;
      } finally {
        staged.setIsPushingChanges(false);
      }
    };

    const pending = doPush();
    pushPromiseRef.current = pending;
    try {
      return await pending;
    } finally {
      if (pushPromiseRef.current === pending) pushPromiseRef.current = null;
    }
  }, [staged, mutatePatch, persistedThemes, setStatusText, themeType, tempToPersistedIdMapRef]);

  useEffect(() => {
    // Auto-push runs when leaving the editor; mutatePatch already sets
    // 'Operation failed' on rejection (#221), so absorb the rethrow here.
    staged.registerAutoPush(() => { void pushChanges().catch(() => undefined); });
  }, [staged, pushChanges]);

  return {
    themeType,
    themes,
    persistedThemes,
    stagedThemes: staged.stagedItems,
    currentThemeId: staged.currentItemId,
    currentTheme: staged.currentItem,
    hasPendingChanges: staged.hasPendingChanges,
    isPushingChanges: staged.isPushingChanges,
    canUndo: staged.canUndo,
    canRedo: staged.canRedo,
    undoDraft: staged.undoDraft,
    redoDraft: staged.redoDraft,
    withHistoryBatch: staged.withHistoryBatch,
    setCurrentThemeId: staged.setCurrentItemId,
    updateThemeDraft,
    replaceThemeElements,
    createTheme,
    duplicateTheme,
    deleteTheme,
    renameTheme,
    reorderTheme,
    pushChanges,
  };
}


export function themeSignature(theme: EditorThemeSource): string {
  return JSON.stringify({ id: theme.id, name: theme.name, width: theme.width, height: theme.height, background: theme.background, elements: theme.elements });
}

function cloneTheme(theme: EditorThemeSource): EditorThemeSource {
  return JSON.parse(JSON.stringify(theme)) as EditorThemeSource;
}
