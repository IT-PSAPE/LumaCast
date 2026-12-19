import { useState } from 'react';
import { useWorkbenchContext } from '@lumacast/stream-studio';
import { Button, DropdownMenu, Tabs, DotsThree, Plus } from '@lumacast/ui';
import { BinControlsProvider, BinControlsSearchField, BinControlsViewOptions } from '@renderer/components/controls/bin-controls';
import { BinShell } from '@renderer/components/layout/bin-shell';
import { useGridSize } from '../../hooks/use-grid-size';
import type { ResourceDrawerViewMode } from '../../types/ui';
import type { StreamView } from './center-panel';
import { SceneBin } from './scene-bin';
import { SourceBin } from './source-bin';
import { useStreamSources } from './stream-sources-context';
import { useStoredChoice } from './use-stored-choice';

type LibraryTab = 'scene' | 'source';

const LIBRARY_TABS = ['scene', 'source'] as const satisfies readonly LibraryTab[];

/** Scene | Source library with search and view options. The `+` creates what the open tab lists. */
export function LibraryDrawer({ view }: { view: StreamView }) {
  const { features } = useWorkbenchContext();
  const { addMenu } = useStreamSources();
  const [tab, setTab] = useStoredChoice<LibraryTab>('lumacast.stream.library-tab', LIBRARY_TABS);
  const [searchValue, setSearchValue] = useState('');
  const [viewModes, setViewModes] = useState<Record<LibraryTab, ResourceDrawerViewMode>>({ scene: 'grid', source: 'grid' });
  const sceneGrid = useGridSize('lumacast.grid-size.stream-scene-bin', 4, 2, 6);
  const sourceGrid = useGridSize('lumacast.grid-size.stream-source-bin', 6, 3, 8);
  const grid = tab === 'scene' ? sceneGrid : sourceGrid;

  function changeTab(next: LibraryTab) {
    setTab(next);
    setSearchValue('');
  }

  return (
    <BinControlsProvider
      searchValue={searchValue}
      onSearchChange={setSearchValue}
      viewMode={viewModes[tab]}
      onViewModeChange={(mode) => setViewModes((current) => ({ ...current, [tab]: mode }))}
      grid={{ value: grid.gridSize, min: grid.min, max: grid.max, step: grid.step, onChange: grid.setGridSize }}
    >
      <Tabs value={tab} onValueChange={(next) => changeTab(next as LibraryTab)} className="contents">
        <footer data-ui-region="stream-library" data-shortcut-panel="stream-library" tabIndex={-1} aria-label="Stream library"
          className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] overflow-hidden border-t border-t-primary bg-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring">
          <div className="flex h-toolbar-sm items-center gap-1.5 border-b border-primary px-1">
            <Tabs.List aria-label="Library" divided={false} className="w-auto shrink-0">
              <Tabs.Tab value="scene">Scene</Tabs.Tab>
              <Tabs.Tab value="source">Source</Tabs.Tab>
            </Tabs.List>
            <div className="ml-auto min-w-28 w-full max-w-xs">
              <BinControlsSearchField placeholder={tab === 'scene' ? 'Search scenes…' : 'Search sources…'} />
            </div>
            <div className="flex shrink-0 items-center gap-0.5 py-0.5">
              <DropdownMenu
                align="end"
                className="min-w-64"
                trigger={<Button.Icon label="View options" variant="ghost" size="md" className="*:size-4"><DotsThree /></Button.Icon>}
              >
                <BinControlsViewOptions />
              </DropdownMenu>
              {tab === 'scene'
                ? <Button.Icon label="New scene" variant="ghost" size="md" onClick={() => features.scenes.addScene()}><Plus /></Button.Icon>
                // In Edit the Sources panel on the right already carries the add menu; one menu, one place.
                : view === 'live' && addMenu}
            </div>
          </div>
          <BinShell>
            <BinShell.Content>
              {tab === 'scene' ? <SceneBin columns={sceneGrid.gridSize} /> : <SourceBin columns={sourceGrid.gridSize} />}
            </BinShell.Content>
          </BinShell>
        </footer>
      </Tabs>
    </BinControlsProvider>
  );
}
