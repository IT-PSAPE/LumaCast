import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getPlaylistEntryItemRef, getSlideItemRef } from '@lumacast/composition';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, PlaylistRow } from '@lumacast/composition';
import type { LyricSaveInput } from '@lumacast/protocol';
import { useCast } from './app-context';
import { commitPatch } from './committed-patch';
import { itemRefKey, useProjectContent } from './use-project-content';
import { useStableActions } from './use-stable-actions';
import { useFollowsHost } from './session/session-store';
import { useLivePort, type LivePort } from './session/live-ports';
import { useThemeEditor } from './asset-editor/asset-editor-context';
import type { ItemCreateOptions, NavigationActionsValue, NavigationContextValue, NavigationStateValue } from '../types/navigation-context-types';
import {
  findFirstPlaylistRowByItemRef,
  findPlaylistRowById,
  itemRefsEqual,
  resolveCurrentItemRef,
  resolveCurrentPlaylistRowId,
  resolvePinnedLyricItemRef,
} from '../utils/navigation-context-utils';
import { castApi } from '@renderer/runtime/cast-gateway';

// #219 item-model refactor decision D9: no libraries, no `PlaylistTree`
// hierarchy — a playlist's rows come straight off the flat snapshot
// (`playlists` + `playlistEntries`), and selection is keyed on a typed
// `ItemRef` rather than a bare id drawn from a merged deck-item id space.

type ContentBrowseSource = 'playlist' | 'project';

const NavigationStateContext = createContext<NavigationStateValue | null>(null);
const NavigationActionsContext = createContext<NavigationActionsValue | null>(null);
/**
 * Counts takes, for the one consumer that must see a repeated take of the same item. It is not part of the
 * navigation state: every list and tile of Show reads that, and would render again for each slide that goes live.
 */
const OutputArmVersionContext = createContext<number | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const { snapshot, mutatePatch, runOperation, setStatusText } = useCast();
  const { presentationsById, lyricsById, slides, resolveItemRef } = useProjectContent();
  const { resolveThemeIdForMutation } = useThemeEditor();

  const [currentPlaylistId, setCurrentPlaylistIdState] = useState<Id | null>(null);
  const [currentPlaylistEntryId, setCurrentPlaylistEntryId] = useState<Id | null>(null);
  const [currentPlaylistItemRef, setCurrentPlaylistItemRef] = useState<ItemRef | null>(null);
  const [currentDrawerItemRef, setCurrentDrawerItemRef] = useState<ItemRef | null>(null);
  const [currentOutputPlaylistEntryId, setCurrentOutputPlaylistEntryId] = useState<Id | null>(null);
  const [currentOutputItemRef, setCurrentOutputItemRef] = useState<ItemRef | null>(null);
  const [deckBrowseSource, setContentBrowseSource] = useState<ContentBrowseSource>('playlist');
  const [outputArmVersion, setOutputArmVersion] = useState(0);
  const [recentlyCreatedId, setRecentlyCreatedId] = useState<Id | null>(null);
  // Holds in-flight create operations keyed by their resolved input so a
  // repeated invocation awaits the same promise instead of creating twice.
  const createItemPromiseRef = useRef(new Map<string, Promise<void>>());

  const itemExists = useCallback((ref: ItemRef): boolean => {
    if (ref.type === 'presentation') return presentationsById.has(ref.id);
    return lyricsById.has(ref.id);
  }, [presentationsById, lyricsById]);

  const currentPlaylistRows = useMemo<PlaylistRow[]>(() => {
    if (!snapshot || !currentPlaylistId) return [];
    return snapshot.playlistEntries
      .filter((row) => row.playlistId === currentPlaylistId)
      .slice()
      .sort((left, right) => left.order - right.order);
  }, [snapshot, currentPlaylistId]);

  // Fresh-install / no-selection recovery: picks the first playlist and, once
  // one is selected, the first still-valid item reference for drawer/playlist
  // browsing — safely on an empty database (no playlists, no items yet).
  useEffect(() => {
    if (!snapshot) return;

    if (!currentPlaylistId || !snapshot.playlists.some((playlist) => playlist.id === currentPlaylistId)) {
      const firstPlaylistId = snapshot.playlists[0]?.id ?? null;
      if (firstPlaylistId !== currentPlaylistId) {
        setCurrentPlaylistIdState(firstPlaylistId);
        if (currentPlaylistId) {
          setCurrentPlaylistEntryId(null);
          setCurrentPlaylistItemRef(null);
        }
        return;
      }
    }

    const rows = snapshot.playlistEntries
      .filter((row) => row.playlistId === currentPlaylistId)
      .slice()
      .sort((left, right) => left.order - right.order);

    const nextDrawerItemRef = resolveCurrentItemRef(currentDrawerItemRef, itemExists);
    if (!itemRefsEqual(nextDrawerItemRef, currentDrawerItemRef)) {
      setCurrentDrawerItemRef(nextDrawerItemRef);
    }

    const nextPlaylistItemRef = resolvePinnedLyricItemRef(currentPlaylistItemRef, rows, itemExists);
    const nextPlaylistEntryId = resolveCurrentPlaylistRowId(currentPlaylistEntryId, rows, nextPlaylistItemRef);
    if (nextPlaylistEntryId !== currentPlaylistEntryId) {
      setCurrentPlaylistEntryId(nextPlaylistEntryId);
    }
    if (!itemRefsEqual(nextPlaylistItemRef, currentPlaylistItemRef)) {
      setCurrentPlaylistItemRef(nextPlaylistItemRef);
    }

    if (deckBrowseSource === 'project' && nextDrawerItemRef === null) {
      setContentBrowseSource('playlist');
    }
  }, [
    deckBrowseSource,
    itemExists,
    currentDrawerItemRef,
    currentPlaylistEntryId,
    currentPlaylistItemRef,
    currentPlaylistId,
    snapshot,
  ]);

  // Program belongs to the item and its original row, independent of the
  // playlist being browsed. Removing that row leaves the item live as a
  // direct output; deleting the item itself clears Program.
  // On a session client only the host decides that something stopped being live.
  const follows = useFollowsHost();
  useEffect(() => {
    if (!snapshot || follows) return;
    if (!currentOutputItemRef || !itemExists(currentOutputItemRef)) {
      if (currentOutputItemRef) setCurrentOutputItemRef(null);
      if (currentOutputPlaylistEntryId) setCurrentOutputPlaylistEntryId(null);
      return;
    }
    if (currentOutputPlaylistEntryId) {
      const row = findPlaylistRowById(snapshot.playlistEntries, currentOutputPlaylistEntryId);
      if (!row || !itemRefsEqual(row.itemRef, currentOutputItemRef)) {
        setCurrentOutputPlaylistEntryId(null);
      }
    }
  }, [snapshot, itemExists, currentOutputItemRef, currentOutputPlaylistEntryId, follows]);

  // `outputArmVersion` stays as it is: mirroring the host is not a new take.
  useLivePort('navigation', useMemo<LivePort>(() => ({
    apply({ slide }) {
      const itemRef = slide?.itemRef ?? null;
      setCurrentOutputPlaylistEntryId(slide?.playlistEntryId ?? null);
      setCurrentOutputItemRef((current) => (itemRefsEqual(current, itemRef) ? current : itemRef));
    },
  }), []));

  const currentItemRef = useMemo(() => (
    deckBrowseSource === 'project' ? currentDrawerItemRef : currentPlaylistItemRef
  ), [deckBrowseSource, currentDrawerItemRef, currentPlaylistItemRef]);

  const currentItem = useMemo(() => resolveItemRef(currentItemRef), [resolveItemRef, currentItemRef]);
  const currentPlaylistItem = useMemo(() => resolveItemRef(currentPlaylistItemRef), [resolveItemRef, currentPlaylistItemRef]);

  const slideCountByItem = useMemo(() => {
    const counts = new Map<string, number>();
    for (const slide of slides) {
      const ref = getSlideItemRef(slide);
      if (!ref) continue;
      const key = itemRefKey(ref);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [slides]);

  const clearRecentlyCreated = () => { setRecentlyCreatedId(null); };

  const clearBrowseSelection = () => {
    setCurrentPlaylistEntryId(null);
    setCurrentPlaylistItemRef(null);
    setCurrentDrawerItemRef(null);
    setContentBrowseSource('playlist');
  };

  const setCurrentPlaylistId = (playlistId: Id | null) => {
    if (playlistId !== currentPlaylistId) {
      clearBrowseSelection();
    }
    setCurrentPlaylistIdState(playlistId);
  };

  const selectPlaylistEntry = (rowId: Id) => {
    const found = findPlaylistRowById(currentPlaylistRows, rowId);
    if (!found) return;
    setCurrentPlaylistEntryId(found.rowId);
    setCurrentPlaylistItemRef(found.itemRef);
    setContentBrowseSource('playlist');
    setStatusText('Opened item');
  };

  const selectPlaylistItem = (itemRef: ItemRef) => {
    const found = findFirstPlaylistRowByItemRef(currentPlaylistRows, itemRef);
    setCurrentPlaylistEntryId(found?.rowId ?? null);
    setCurrentPlaylistItemRef(itemRef);
    setContentBrowseSource('playlist');
    setStatusText('Opened item');
  };

  const browseItem = (itemRef: ItemRef) => {
    setCurrentDrawerItemRef(itemRef);
    setContentBrowseSource('project');
    setStatusText('Browsing item');
  };

  // The next slide of the item that is on is no change to what is on.
  const setOutputItemRef = (itemRef: ItemRef) => {
    setCurrentOutputItemRef((current) => (itemRefsEqual(current, itemRef) ? current : itemRef));
  };

  const armOutputItem = (itemRef: ItemRef) => {
    setCurrentOutputPlaylistEntryId(null);
    setOutputItemRef(itemRef);
    setOutputArmVersion((current) => current + 1);
  };

  const armOutputPlaylistEntry = (rowId: Id) => {
    // Another operator may take a row of a playlist this machine is not browsing.
    const found = findPlaylistRowById(snapshot?.playlistEntries ?? [], rowId);
    if (!found) return;
    setCurrentOutputPlaylistEntryId(found.rowId);
    setOutputItemRef(found.itemRef);
    setOutputArmVersion((current) => current + 1);
  };

  const clearOutputItem = () => {
    setCurrentOutputPlaylistEntryId(null);
    setCurrentOutputItemRef(null);
  };

  const createPlaylist = async () => {
    const { upserts } = await commitPatch(mutatePatch, () => castApi.createPlaylist('New Playlist'));
    setStatusText('Created playlist');
    const createdId = upserts.playlists?.[0]?.id;
    if (createdId) {
      setCurrentPlaylistId(createdId);
      setRecentlyCreatedId(createdId);
    }
  };

  // Atomic item creation used by both the legacy app-menu commands (File >
  // New Presentation) and the create-item dialog: resolves any staged
  // theme first, then creates via the single `createItem` operation, which
  // returns the created id directly (never inferred by diffing arrays).
  const createItem = async (input: ItemCreateOptions) => {
    const dedupeKey = JSON.stringify([input.type, input.name, input.themeId ?? null, input.blankSlideMode ?? null, input.playlistId ?? null, input.position ?? null]);
    const inFlight = createItemPromiseRef.current.get(dedupeKey);
    if (inFlight) return inFlight;

    const run = (async () => {
      const trimmedName = input.name.trim() || (input.type === 'lyric' ? 'New Lyric' : 'New Presentation');
      const labelType = input.type === 'lyric' ? 'lyric' : 'deck';

      await runOperation(`Creating ${labelType}...`, async () => {
        let resolvedThemeId: Id | null = null;
        if (input.themeId) {
          resolvedThemeId = await resolveThemeIdForMutation(input.themeId);
          if (!resolvedThemeId) {
            throw new Error('Failed to resolve theme. Theme persistence may have failed.');
          }
        }

        const result = await castApi.createItem({
          type: input.type,
          title: trimmedName,
          themeId: resolvedThemeId,
          ...(input.type === 'lyric' && input.blankSlideMode ? { blankSlideMode: input.blankSlideMode } : {}),
          playlistId: input.playlistId ?? null,
          position: input.position,
        });
        await mutatePatch(async () => result.patch);

        setCurrentDrawerItemRef({ type: input.type, id: result.itemId });
        setContentBrowseSource('project');
        setRecentlyCreatedId(result.itemId);
        setStatusText(`Created ${labelType}`);
      });
    })();

    createItemPromiseRef.current.set(dedupeKey, run);
    try {
      await run;
    } finally {
      createItemPromiseRef.current.delete(dedupeKey);
    }
  };

  const createPresentation = async () => {
    await createItem({ type: 'presentation', name: 'New Presentation' });
  };

  // Saves a whole lyric (new or existing) in one repository transaction. A new
  // lyric is selected the way `createItem` selects one; an existing lyric stays
  // where it is. Errors are left to the caller so the editor can stay open.
  const saveLyric = async (input: LyricSaveInput) => {
    await runOperation('Saving lyrics...', async () => {
      let resolvedThemeId: Id | null = null;
      if (input.themeId) {
        resolvedThemeId = await resolveThemeIdForMutation(input.themeId);
        if (!resolvedThemeId) {
          throw new Error('Failed to resolve theme. Theme persistence may have failed.');
        }
      }

      const result = await castApi.saveLyric({ ...input, themeId: resolvedThemeId });
      await mutatePatch(async () => result.patch);

      if (!input.lyricId) {
        setCurrentDrawerItemRef({ type: 'lyric', id: result.itemId });
        setContentBrowseSource('project');
        setRecentlyCreatedId(result.itemId);
      }
      setStatusText(input.lyricId ? 'Saved lyrics' : 'Created lyric');
    });
  };

  const createSeparator = async () => {
    if (!currentPlaylistId) return;
    const { upserts } = await commitPatch(mutatePatch, () => castApi.createSeparator(currentPlaylistId, 'New Separator'));
    setStatusText('Created separator');
    const createdId = upserts.playlistEntries?.[0]?.id;
    if (createdId) setRecentlyCreatedId(createdId);
  };

  const renameSeparator = async (id: Id, label: string) => {
    await mutatePatch(() => castApi.renameSeparator(id, label));
    setStatusText(`Renamed separator: ${label}`);
  };

  const setSeparatorColor = async (id: Id, colorKey: string | null) => {
    await mutatePatch(() => castApi.setSeparatorColor(id, colorKey));
    setStatusText('Updated separator color');
  };

  const addItemToPlaylist = async (playlistId: Id, itemRef: ItemRef, position?: number): Promise<Id | null> => {
    const { upserts } = await commitPatch(mutatePatch, () => castApi.addItemToPlaylist(playlistId, itemRef, position));
    // Main answers with the whole playlist, where the same item may appear more than once.
    const createdId = upserts.playlistEntries
      ?.filter((row) => row.kind !== 'separator' && itemRefsEqual(getPlaylistEntryItemRef(row), itemRef))
      .reduce<PlaylistRow | null>((newest, row) => (newest && newest.createdAt > row.createdAt ? newest : row), null)?.id ?? null;
    setStatusText('Added item to playlist');
    if (createdId && playlistId === currentPlaylistId) {
      setCurrentPlaylistEntryId(createdId);
      setCurrentPlaylistItemRef(itemRef);
      setContentBrowseSource('playlist');
    }
    return createdId;
  };

  const renamePlaylist = async (id: Id, name: string) => {
    await mutatePatch(() => castApi.renamePlaylist(id, name));
    setStatusText(`Renamed playlist: ${name}`);
  };

  const setPlaylistIcon = async (id: Id, icon: string | null) => {
    await mutatePatch(() => castApi.setPlaylistIcon(id, icon));
  };

  const reorderPlaylist = async (playlistId: Id, newOrder: number) => {
    await mutatePatch(() => castApi.setPlaylistOrder(playlistId, newOrder));
    setStatusText('Reordered playlist');
  };

  const movePlaylistRow = async (rowId: Id, newOrder: number) => {
    await mutatePatch(() => castApi.movePlaylistRow(rowId, newOrder));
    setStatusText('Moved item');
  };

  const removePlaylistRow = async (rowId: Id) => {
    await mutatePatch(() => castApi.removePlaylistRow(rowId));
    setStatusText('Removed item from playlist');
  };

  const renameItem = async (itemRef: ItemRef, title: string) => {
    if (itemRef.type === 'presentation') {
      await mutatePatch(() => castApi.renamePresentation(itemRef.id, title));
    } else {
      await mutatePatch(() => castApi.renameLyric(itemRef.id, title));
    }
    setStatusText(`Renamed item: ${title}`);
  };

  const deleteItem = async (itemRef: ItemRef) => {
    if (itemRef.type === 'presentation') {
      await mutatePatch(() => castApi.deletePresentation(itemRef.id));
    } else {
      await mutatePatch(() => castApi.deleteLyric(itemRef.id));
    }
    setStatusText('Deleted item');
  };

  const moveItem = async (itemRef: ItemRef, direction: 'up' | 'down') => {
    if (itemRef.type === 'presentation') {
      await mutatePatch(() => castApi.movePresentation(itemRef.id, direction));
    } else {
      await mutatePatch(() => castApi.moveLyric(itemRef.id, direction));
    }
    setStatusText(direction === 'up' ? 'Moved item up' : 'Moved item down');
  };

  const stateValue = useMemo<NavigationStateValue>(() => ({
    currentPlaylistId,
    currentPlaylistRows,
    currentPlaylistEntryId,
    currentItemRef,
    currentPlaylistItemRef,
    currentDrawerItemRef,
    currentOutputPlaylistEntryId,
    currentOutputItemRef,
    currentItem,
    currentPlaylistItem,
    isDetachedDeckBrowser: deckBrowseSource === 'project',
    slideCountByItem,
    recentlyCreatedId,
  }), [
    currentDrawerItemRef,
    currentItem,
    currentItemRef,
    currentOutputItemRef,
    currentOutputPlaylistEntryId,
    currentPlaylistEntryId,
    currentPlaylistId,
    currentPlaylistItem,
    currentPlaylistItemRef,
    currentPlaylistRows,
    deckBrowseSource,
    recentlyCreatedId,
    slideCountByItem,
  ]);

  const actionsValue = useStableActions<NavigationActionsValue>({
    selectPlaylistEntry,
    selectPlaylistItem,
    browseItem,
    armOutputPlaylistEntry,
    armOutputItem,
    clearOutputItem,
    setCurrentPlaylistId,
    clearRecentlyCreated,
    createPlaylist,
    createPresentation,
    createItem,
    saveLyric,
    createSeparator,
    renameSeparator,
    setSeparatorColor,
    addItemToPlaylist,
    renamePlaylist,
    setPlaylistIcon,
    renameItem,
    deleteItem,
    moveItem,
    reorderPlaylist,
    movePlaylistRow,
    removePlaylistRow,
  });

  return (
    <NavigationStateContext.Provider value={stateValue}>
      <NavigationActionsContext.Provider value={actionsValue}>
        <OutputArmVersionContext.Provider value={outputArmVersion}>{children}</OutputArmVersionContext.Provider>
      </NavigationActionsContext.Provider>
    </NavigationStateContext.Provider>
  );
}

export function useNavigationState(): NavigationStateValue {
  const context = useContext(NavigationStateContext);
  if (!context) throw new Error('useNavigationState must be used within NavigationProvider');
  return context;
}
export function useNavigationActions(): NavigationActionsValue {
  const context = useContext(NavigationActionsContext);
  if (!context) throw new Error('useNavigationActions must be used within NavigationProvider');
  return context;
}
/** Changes with every take, also one of the item that is on already. */
export function useOutputArmVersion(): number {
  const version = useContext(OutputArmVersionContext);
  if (version === null) throw new Error('useOutputArmVersion must be used within NavigationProvider');
  return version;
}
export function useNavigation(): NavigationContextValue {
  const state = useNavigationState();
  const actions = useNavigationActions();
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}
