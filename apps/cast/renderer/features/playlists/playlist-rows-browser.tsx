import { useCallback, useRef } from 'react';
import { Plus } from 'lucide-react';
import { Button, EmptyState, Label, ScrollArea } from '@lumacast/ui';
import { LumaCastPanel } from '@renderer/components/layout/panel';
import { useNavigation } from '../../contexts/navigation-context';
import { PlaylistRowList } from './playlist-row-list';

// #219 item-model refactor decision D5/D9: replaces the accordion-of-groups
// browser — a playlist's rows are already flat and ordered, so this renders
// them straight through: a separator row is a plain non-collapsing divider,
// never a container, and sits as a sibling of the item rows around it.
export function PlaylistRowsBrowser() {
  const { currentPlaylistId, currentPlaylistRows, createSeparator } = useNavigation();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const getScrollElement = useCallback(() => viewportRef.current, []);

  function handleNewSeparator() { void createSeparator(); }

  if (!currentPlaylistId) {
    return <EmptyState.Root fill><EmptyState.Title>Select a playlist</EmptyState.Title></EmptyState.Root>;
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <LumaCastPanel.Group>
        <LumaCastPanel.GroupTitle className='border-t'>
          <Label.xs className='mr-auto'>Items</Label.xs>
          <Button.Icon onClick={handleNewSeparator} aria-label="New separator" title="New separator">
            <Plus />
          </Button.Icon>
        </LumaCastPanel.GroupTitle>
      </LumaCastPanel.Group>

      <LumaCastPanel.Group className="flex-1 min-h-0">
        <ScrollArea className="size-full" viewportClassName="scroll-p-2" viewportRef={viewportRef}>
            <PlaylistRowList rows={currentPlaylistRows} playlistId={currentPlaylistId} getScrollElement={getScrollElement} />
        </ScrollArea>
      </LumaCastPanel.Group>
    </div>
  );
}
