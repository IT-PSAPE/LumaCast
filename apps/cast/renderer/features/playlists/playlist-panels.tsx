import { useCallback } from 'react';
import type { Id } from '@lumacast/kernel';
import type { Playlist } from '@lumacast/composition';
import { useNavigation } from '@renderer/contexts/navigation-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useCast } from '@renderer/contexts/app-context';
import { Panel, Button, useConfirm, ScrollArea, Plus } from '@lumacast/ui';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { SortableList, useSortableOrder } from '@renderer/components/layout/sortable-list';
import { commitSelectedReorder } from '@lumacast/selection';
import type { SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { PlaylistRowsBrowser } from './playlist-rows-browser';
import { PlaylistRow } from './playlist-row';
import { usePlaylistPanelManagement } from './use-playlist-panel-management';
import { useMultiSelection, useMultiSelectionKeyHandler } from '@lumacast/selection';
import type { KeyboardEvent } from 'react';
import { adjacentCollectionIndex, allowCollectionSelectionShortcut, consumeCollectionShortcut, getCollectionShortcut } from '@renderer/utils/collection-shortcuts';
import { useCollectionPanelShortcuts } from '@renderer/utils/use-collection-panel-shortcuts';

// #219 item-model refactor decision D4: playlists are global — there is no
// library hierarchy above them any more, so this panel is just "the list of
// playlists" plus the rows of whichever one is selected. No back-to-libraries
// chevron, no library name header.
const playlistId = (playlist: Playlist) => playlist.id;

export function PlaylistPanels() {
  const { createPlaylist, reorderPlaylist, currentPlaylistId, setCurrentPlaylistId } = useNavigation();
  const { snapshot } = useCast();
  const { playlists: orderedPlaylists } = useProjectContent();
  const getPlaylistLabel = useCallback((id: Id) => orderedPlaylists.find((playlist) => playlist.id === id)?.name ?? null, [orderedPlaylists]);
  const { deletePlaylist, movePlaylist } = usePlaylistPanelManagement();
  const confirm = useConfirm();
  const orderedPlaylistIds = orderedPlaylists.map(playlistId);
  const selection = useMultiSelection(orderedPlaylistIds, 'playlists');
  const { panelRef, onFocus, onBlur, handlePanelShortcut } = useCollectionPanelShortcuts({
    visibleIds: orderedPlaylistIds, selectedIds: selection.selectedIds, currentId: currentPlaylistId, canRename: true,
    onSelectAll: selection.selectAll, onClearSelection: selection.clearSelection,
    onToggle: (id) => selection.select(id, { ctrlKey: true }),
  });
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });

  function getActionPlaylists(clickedId: Id): Playlist[] {
    const byId = new Map(orderedPlaylists.map((playlist) => [playlist.id, playlist]));
    return selection.actionIds(clickedId).flatMap((id) => {
      const playlist = byId.get(id);
      return playlist ? [playlist] : [];
    });
  }

  function retainSelection(ids: readonly Id[]) {
    const visible = [...ids].sort((left, right) => orderedPlaylistIds.indexOf(left) - orderedPlaylistIds.indexOf(right));
    selection.clearSelection();
    visible.forEach((id, index) => selection.select(id, index === 0 ? {} : { ctrlKey: true }));
  }

  async function handleDeletePlaylists(playlists: readonly Playlist[]) {
    const ok = await confirm({
      title: `Delete ${playlists.length} playlists?`,
      description: 'All entries and separators in these playlists will be removed. This action cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;

    for (let index = 0; index < playlists.length; index += 1) {
      try {
        await deletePlaylist(playlists[index].id);
      } catch {
        retainSelection(playlists.slice(index).map((playlist) => playlist.id));
        return;
      }
    }
    selection.clearSelection();
  }

  async function handleMovePlaylists(playlists: readonly Playlist[], direction: 'up' | 'down') {
    const ordered = direction === 'up' ? [...playlists] : [...playlists].reverse();
    for (let index = 0; index < ordered.length; index += 1) {
      try {
        await movePlaylist(ordered[index].id, direction);
      } catch {
        retainSelection(ordered.slice(index).map((playlist) => playlist.id));
        return;
      }
    }
  }

  const commitReorder = useCallback(
    // Deliberately unguarded: useSortableOrder needs the rejection to know it
    // must put the playlist back where it came from.
    (change: SortableOrderCommit) => commitSelectedReorder(change, reorderPlaylist),
    [reorderPlaylist],
  );

  const { items: playlists, dnd } = useSortableOrder({
    items: orderedPlaylists,
    getId: playlistId,
    commit: commitReorder,
    selectedIds: selection.selectedIds,
  });

  function handleCreate() { void createPlaylist().catch(() => undefined); }

  function handlePlaylistKeys(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof HTMLElement)
      || target.closest('input, textarea, select, button, [contenteditable="true"]')) return;
    if (handlePanelShortcut(event)) return;
    const shortcut = getCollectionShortcut(event);
    if (shortcut === 'previous' || shortcut === 'next') {
      consumeCollectionShortcut(event, shortcut);
      if (dnd.activeId) return;
      const focusedId = target.closest<HTMLElement>('[data-playlist-id]')?.dataset.playlistId ?? currentPlaylistId;
      const index = adjacentCollectionIndex(playlists, playlists.findIndex((playlist) => playlist.id === focusedId), shortcut);
      if (index === null) return;
      const id = playlists[index].id;
      selection.select(id);
      setCurrentPlaylistId(id);
      event.currentTarget.focus({ preventScroll: true });
      [...event.currentTarget.querySelectorAll<HTMLElement>('[data-playlist-id]')]
        .find((row) => row.dataset.playlistId === id)?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (allowCollectionSelectionShortcut(event)) handleSelectionKeys(event);
  }

  if (!snapshot) return null;

  return (
    <Panel divider="end">
      <SplitPanel.Panel splitId="playlist-panel" orientation="vertical" className="min-h-0 flex-1">
        <SplitPanel.Segment id="playlist-list" defaultSize={200} minSize={120}>
          <Panel>
            <Panel.Header>
              <Panel.HeaderContent>Playlists</Panel.HeaderContent>
              <Panel.HeaderActions>
                <Button.Icon onClick={handleCreate} aria-label="New playlist" title="New playlist">
                  <Plus />
                </Button.Icon>
              </Panel.HeaderActions>
            </Panel.Header>
            <Panel.Body>
              <ScrollArea
                className="size-full"
                viewportClassName="p-2 scroll-p-2"
                aria-label="Playlists"
                viewportRef={panelRef}
                viewportRole="list"
                viewportProps={{
                  'data-shortcut-panel': 'playlist',
                  'data-shortcut-selection': JSON.stringify([currentPlaylistId, ...selection.selectedIds]),
                  'data-file-shortcuts': 'allow',
                  tabIndex: -1,
                  onFocus,
                  onBlur,
                }}
                onViewportKeyDown={handlePlaylistKeys}
              >
                <>
                  <SortableList.Root {...dnd} getItemLabel={getPlaylistLabel}>
                    {playlists.map((playlist) => (
                      <PlaylistRow
                        key={playlist.id}
                        playlist={playlist}
                        isMultiSelected={selection.selectedIds.has(playlist.id)}
                        actionPlaylists={getActionPlaylists(playlist.id)}
                        onSelectionClick={(id, event) => {
                          selection.select(id, event);
                          return Boolean(event.shiftKey || event.metaKey || event.ctrlKey);
                        }}
                        onDeletePlaylists={handleDeletePlaylists}
                        onMovePlaylists={handleMovePlaylists}
                      />
                    ))}
                  </SortableList.Root>
                </>
              </ScrollArea>
            </Panel.Body>
          </Panel>
        </SplitPanel.Segment>
        <SplitPanel.Segment id="playlist-rows" fill defaultSize={320} minSize={180}>
          <PlaylistRowsBrowser />
        </SplitPanel.Segment>
      </SplitPanel.Panel>
    </Panel>
  );
}
